import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Subject, debounceTime, forkJoin } from 'rxjs';
import { Page } from '../../core/models/common.model';
import { StudentDatabase, StudentIssueCode, StudentRecord, StudentRevision, StudentValidationReport } from '../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../core/services/class-coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../shared/ui/body-portal.directive';
import { IconComponent } from '../../shared/ui/icon.component';
import { saveFile } from '../coordination/faculty/save-file';
import { SheetImportDialogComponent } from './sheet-import-dialog.component';
import { StudentFormDialogComponent } from './student-form-dialog.component';

/**
 * The class's official student database (API_CONTRACT §21.2): keep a draft, validate
 * it, finalize it as a numbered revision. Later changes go through a new revision,
 * and the last finalized one stays official until then.
 */
@Component({
  selector: 'app-student-records',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, IconComponent, BodyPortalDirective, SheetImportDialogComponent, StudentFormDialogComponent],
  host: { class: 'block space-y-6' },
  template: `
    @if (db(); as d) {
      <section class="panel" aria-label="Student records status">
        <div class="panel-grid grid-cols-2 lg:grid-cols-4">
          <div class="panel-cell px-6 py-5">
            <p class="stat-label">Status</p>
            <p class="mt-2"><span class="chip" [ngClass]="d.status === 'FINALIZED' ? 'chip-neutral' : 'chip-brand'">
              @if (d.status === 'FINALIZED') { <app-icon name="lock" class="h-3 w-3" /> Finalized } @else if (d.officialRevision) { Revision in progress } @else { Draft }
            </span></p>
            <p class="stat-meta">
              @if (d.officialRevision) { Revision {{ d.officialRevision }} is official } @else { Not official yet }
            </p>
          </div>
          <div class="panel-cell px-6 py-5">
            <p class="stat-label">Class strength</p>
            <p class="stat-value">{{ d.strength }}</p>
            <p class="stat-meta">{{ d.status === 'DRAFT' ? 'in this draft' : 'on the official list' }}</p>
          </div>
          <div class="panel-cell px-6 py-5">
            <p class="stat-label">Need correction</p>
            <p class="stat-value" [class.text-gap]="d.summary.studentsNeedingCorrection > 0">{{ d.summary.studentsNeedingCorrection }}</p>
            <p class="stat-meta">{{ d.summary.warnings }} {{ d.summary.warnings === 1 ? 'detail' : 'details' }} missing</p>
          </div>
          <div class="panel-cell px-6 py-5">
            <p class="stat-label">Faculty accepted</p>
            <p class="stat-value">{{ d.acceptance.accepted }}<span class="text-ink-faint"> / {{ d.acceptance.total }}</span></p>
            <p class="stat-meta">{{ d.openCorrections }} open {{ d.openCorrections === 1 ? 'correction' : 'corrections' }}</p>
          </div>
        </div>
      </section>

      @if (d.status === 'FINALIZED') {
        <div class="alert alert-info" role="status">
          <app-icon name="lock" class="mt-0.5 h-4 w-4" />
          <p class="flex-1">Revision {{ d.officialRevision }} was finalized by {{ d.finalizedBy }} on {{ d.finalizedAt | date: 'd MMM y' }}. To change anything, start a revision: this list stays official until the new one is finalized.</p>
          <button type="button" class="btn btn-outline btn-sm" (click)="revising.set(true); reason = ''; actionError.set(null)">Start a revision</button>
        </div>
      } @else if (d.officialRevision) {
        <div class="alert border-brand-200 bg-brand-50 text-ink" role="status">
          <app-icon name="alert" class="mt-0.5 h-4 w-4 text-brand" />
          <p class="flex-1">You’re editing revision {{ d.revision }}. Faculty keep using revision {{ d.officialRevision }} until you finalize this one.</p>
        </div>
      }

      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap gap-3">
          <div class="field w-full sm:w-72">
            <label class="sr-only" for="sr-search">Search students</label>
            <input id="sr-search" type="search" class="field-input h-10" placeholder="Search by name, roll number or PRN" [(ngModel)]="search" (ngModelChange)="searchChanges.next()" />
          </div>
          <div class="field w-full sm:w-52">
            <label class="sr-only" for="sr-filter">Filter</label>
            <select id="sr-filter" class="field-select h-10" [(ngModel)]="filter" (ngModelChange)="goToPage(0)">
              <option value="ALL">All students</option>
              <option value="NEEDS_CORRECTION">Needing correction</option>
            </select>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn btn-outline" [disabled]="busy()" (click)="exportSheet()"><app-icon name="download" class="h-4 w-4" /> Export to Excel</button>
          @if (d.status === 'DRAFT') {
            <button type="button" class="btn btn-outline" (click)="importing.set(true)"><app-icon name="upload" class="h-4 w-4" /> Import from Excel</button>
            <button type="button" class="btn btn-outline" (click)="editing.set(null)"><app-icon name="plus" class="h-4 w-4" /> Add student</button>
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="validate()"><app-icon name="check" class="h-4 w-4" /> Validate and finalize</button>
          }
        </div>
      </div>
    }

    @if (notice()) {
      <div class="alert alert-info" role="status">
        <app-icon name="check" class="mt-0.5 h-4 w-4" [stroke]="2" />
        <p class="flex-1">{{ notice() }}</p>
        <button type="button" class="btn btn-ghost btn-icon h-7 w-7" (click)="notice.set(null)" aria-label="Dismiss" title="Dismiss"><app-icon name="close" class="h-4 w-4" /></button>
      </div>
    }
    @if (actionError() && !revising() && !report() && !deleting()) {
      <div class="alert alert-error" role="alert">
        <app-icon name="alert" class="mt-0.5 h-4 w-4" />
        <p class="flex-1">{{ actionError() }}</p>
        <button type="button" class="btn btn-ghost btn-icon h-7 w-7" (click)="actionError.set(null)" aria-label="Dismiss" title="Dismiss"><app-icon name="close" class="h-4 w-4" /></button>
      </div>
    }

    @if (loading() && !page()) {
      <div class="skeleton h-80" aria-busy="true" aria-label="Loading students"></div>
    } @else if (error()) { @let e = error()!;
      <div class="alert alert-error" role="alert">
        <app-icon name="alert" class="mt-0.5 h-4 w-4" />
        <div class="flex-1"><p class="font-semibold">Couldn’t load the students</p><p class="mt-0.5">{{ e.message }}</p></div>
        <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
      </div>
    } @else if (page()) { @let p = page()!;
      @if (p.totalElements === 0 && !search && filter === 'ALL') {
        <div class="card empty-state py-12">
          <app-icon name="users" class="h-6 w-6 text-ink-muted" />
          <p class="empty-title">No students yet</p>
          <p class="empty-text">Add them one by one, or import the whole class from an Excel sheet.</p>
        </div>
      } @else {
        <section class="card overflow-hidden" [class.opacity-60]="loading()" aria-label="Students">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th class="th">Roll number</th>
                  <th class="th">Student</th>
                  <th class="th">PRN</th>
                  <th class="th">Contact</th>
                  <th class="th">Home town</th>
                  <th class="th">Record</th>
                  <th class="th md:sticky md:right-0 md:border-l md:bg-paper-deep"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                @for (s of p.content; track s.studentId) {
                  <tr>
                    <td class="td tnum whitespace-nowrap font-medium text-ink">{{ s.rollNumber || '—' }}</td>
                    <td class="td">
                      <p class="font-medium text-ink">{{ s.fullName || '—' }}</p>
                      <p class="text-[13px] text-ink-muted">{{ s.email || '—' }}</p>
                    </td>
                    <td class="td tnum whitespace-nowrap">{{ s.prn || '—' }}</td>
                    <td class="td tnum whitespace-nowrap">{{ s.phone || '—' }}</td>
                    <td class="td whitespace-nowrap">{{ s.homeTown || '—' }}</td>
                    <td class="td min-w-[180px]">
                      @if (errorCount(s); as n) {
                        <span class="chip chip-gap">{{ n }} to correct</span>
                        <ul class="mt-1 space-y-0.5 text-xs text-gap">
                          @for (i of s.issues; track i.field + i.code) { @if (i.severity === 'ERROR') { <li>{{ i.message }}</li> } }
                        </ul>
                      } @else if (s.issues.length) {
                        <span class="chip chip-neutral" [title]="warningText(s)">{{ s.issues.length }} missing</span>
                      } @else {
                        <span class="chip chip-neutral"><app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> Complete</span>
                      }
                    </td>
                    <td class="td md:sticky md:right-0 md:border-l md:border-line-soft md:bg-surface">
                      <div class="flex justify-end gap-1 whitespace-nowrap">
                        @if (db()?.status === 'DRAFT') {
                          <button type="button" class="btn btn-ghost btn-sm" (click)="editing.set(s)" [attr.aria-label]="'Edit ' + s.fullName">Edit</button>
                          <button type="button" class="btn btn-danger-quiet btn-sm" (click)="deleting.set(s); actionError.set(null)" [attr.aria-label]="'Delete ' + s.fullName">Delete</button>
                        } @else {
                          <button type="button" class="btn btn-ghost btn-sm" (click)="viewing.set(s)" [attr.aria-label]="'View ' + s.fullName">View</button>
                        }
                      </div>
                    </td>
                  </tr>
                } @empty {
                  <tr><td class="td py-10 text-center text-ink-muted" colspan="7">No students match this search.</td></tr>
                }
              </tbody>
            </table>
          </div>
          <div class="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-ink-muted">
            <span>{{ p.totalElements }} {{ p.totalElements === 1 ? 'student' : 'students' }}</span>
            @if (p.totalPages > 1) {
              <span class="flex items-center gap-2">
                <button type="button" class="btn btn-ghost btn-sm" [disabled]="p.page === 0" (click)="goToPage(p.page - 1)">Previous</button>
                <span class="tnum">Page {{ p.page + 1 }} of {{ p.totalPages }}</span>
                <button type="button" class="btn btn-ghost btn-sm" [disabled]="p.page + 1 >= p.totalPages" (click)="goToPage(p.page + 1)">Next</button>
              </span>
            }
          </div>
        </section>
      }
    }

    @if (revisions().length) {
      <section aria-labelledby="sr-history">
        <h3 id="sr-history" class="text-[15px] font-semibold text-ink">Finalized revisions</h3>
        <div class="card mt-3 overflow-hidden">
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th class="th">Revision</th><th class="th">Finalized</th><th class="th">Students</th><th class="th">Changes</th><th class="th">Why</th></tr></thead>
              <tbody>
                @for (r of revisions(); track r.revision) {
                  <tr>
                    <td class="td tnum font-medium text-ink">{{ r.revision }}</td>
                    <td class="td whitespace-nowrap">{{ r.finalizedAt | date: 'd MMM y' }} · {{ r.finalizedBy }}</td>
                    <td class="td tnum">{{ r.strength }}</td>
                    <td class="td whitespace-nowrap text-[13px]">+{{ r.changes.added }} added, {{ r.changes.edited }} edited, {{ r.changes.removed }} removed</td>
                    <td class="td text-[13px]">{{ r.reason || 'First list' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      </section>
    }

    @if (editing() !== undefined) {
      <app-student-form-dialog [classRecordId]="classRecordId()" [student]="editing() ?? null" (saved)="onSaved($event)" (closed)="editing.set(undefined)" />
    }
    @if (viewing(); as s) {
      <app-student-form-dialog [classRecordId]="classRecordId()" [student]="s" [readOnly]="true" (closed)="viewing.set(null)" />
    }
    @if (importing()) {
      <app-sheet-import-dialog heading="Import students from Excel"
                               help="One row per student, with the columns in the template. Students already in the class are skipped, never overwritten."
                               [upload]="uploadStudents" [commit]="commitStudents" [template]="studentTemplate"
                               (imported)="onImported($event.imported)" (closed)="importing.set(false)" />
    }

    @if (deleting(); as s) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || deleting.set(null)">
        <div class="modal max-w-md" role="dialog" aria-modal="true" aria-labelledby="sr-del-title" (click)="$event.stopPropagation()">
          <div class="p-6">
            <h3 id="sr-del-title" class="font-serif text-2xl font-light text-ink">Delete {{ s.fullName }}?</h3>
            <p class="mt-3 text-sm leading-relaxed text-ink-soft">Roll number {{ s.rollNumber || '—' }} is removed from this draft. Revisions already finalized keep their copy.</p>
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="deleting.set(null)">Cancel</button>
            <button type="button" class="btn btn-danger" [disabled]="busy()" (click)="confirmDelete(s)">
              @if (busy()) { <span class="spinner"></span> Deleting… } @else { Delete student }
            </button>
          </div>
        </div>
      </div>
    }

    @if (report(); as r) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || report.set(null)">
        <div class="modal flex max-h-[92vh] max-w-2xl flex-col" role="dialog" aria-modal="true" aria-labelledby="sr-val-title" (click)="$event.stopPropagation()">
          <div class="border-b border-line px-6 py-5">
            <h3 id="sr-val-title" class="font-serif text-2xl font-light text-ink">{{ r.canFinalize ? 'Ready to finalize' : 'Correct these first' }}</h3>
            <p class="mt-1 text-sm text-ink-soft">{{ r.strength }} {{ r.strength === 1 ? 'student' : 'students' }} checked.</p>
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            @for (b of r.blockers; track b) { <div class="alert alert-error mb-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ b }}</p></div> }
            <dl class="grid grid-cols-2 gap-3 sm:grid-cols-3">
              @for (c of issueCodes; track c.code) {
                <div class="rounded-lg border border-line p-3">
                  <dt class="text-xs text-ink-muted">{{ c.label }}</dt>
                  <dd class="mt-1 font-serif text-2xl font-light tnum" [class.text-gap]="r.counts[c.code] > 0 && c.code !== 'MISSING_INFORMATION'">{{ r.counts[c.code] }}</dd>
                </div>
              }
            </dl>
            @if (errors(r).length) {
              <ul class="mt-5 divide-y divide-line rounded-lg border border-line text-sm">
                @for (i of errors(r); track i.studentId + i.code + i.field) {
                  <li class="px-4 py-2.5"><span class="font-medium text-ink">{{ i.rollNumber || 'No roll number' }} · {{ i.fullName || 'No name' }}:</span> {{ i.message }}</li>
                }
              </ul>
            }
            @if (r.canFinalize) {
              <p class="mt-5 text-sm text-ink-soft">
                Finalizing makes this revision the class’s official list and locks it. Faculty teaching the class get a notification and an email, and each reviews and accepts it before it reaches their workbook.
                @if (r.counts.MISSING_INFORMATION) { {{ r.counts.MISSING_INFORMATION }} missing {{ r.counts.MISSING_INFORMATION === 1 ? 'detail doesn’t' : 'details don’t' }} block this. }
              </p>
            }
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="report.set(null)">{{ r.canFinalize ? 'Cancel' : 'Close' }}</button>
            @if (r.canFinalize) {
              <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="finalize()">
                @if (busy()) { <span class="spinner"></span> Finalizing… } @else { <app-icon name="lock" class="h-4 w-4" /> Finalize and notify faculty }
              </button>
            }
          </div>
        </div>
      </div>
    }

    @if (revising()) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || revising.set(false)">
        <form class="modal max-w-md" role="dialog" aria-modal="true" aria-labelledby="sr-rev-title" (click)="$event.stopPropagation()" (ngSubmit)="startRevision()">
          <div class="p-6">
            <h3 id="sr-rev-title" class="font-serif text-2xl font-light text-ink">Start a revision</h3>
            <p class="mt-3 text-sm leading-relaxed text-ink-soft">The list opens as a new draft. Revision {{ db()?.officialRevision }} stays official, and faculty workbooks keep using it, until you finalize the new one and they accept it.</p>
            <div class="field mt-4">
              <label class="field-label" for="sr-reason">Why is it changing?</label>
              <textarea id="sr-reason" class="field-textarea" name="reason" [(ngModel)]="reason" required></textarea>
            </div>
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="revising.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !reason.trim()">
              @if (busy()) { <span class="spinner"></span> Starting… } @else { Start revision }
            </button>
          </div>
        </form>
      </div>
    }
  `,
})
export class StudentRecordsComponent implements OnInit {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classRecordId = input.required<string>();

  readonly db = signal<StudentDatabase | null>(null);
  readonly page = signal<Page<StudentRecord> | null>(null);
  readonly revisions = signal<StudentRevision[]>([]);
  readonly report = signal<StudentValidationReport | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<WorkspaceError | null>(null);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  /** null = add, a record = edit, undefined = closed. */
  readonly editing = signal<StudentRecord | null | undefined>(undefined);
  readonly viewing = signal<StudentRecord | null>(null);
  readonly deleting = signal<StudentRecord | null>(null);
  readonly importing = signal(false);
  readonly revising = signal(false);

  search = '';
  filter: 'ALL' | 'NEEDS_CORRECTION' = 'ALL';
  reason = '';
  readonly pageSize = 25;
  private readonly pageIndex = signal(0);
  readonly searchChanges = new Subject<void>();

  readonly issueCodes: { code: StudentIssueCode; label: string }[] = [
    { code: 'MISSING_REQUIRED', label: 'Required fields blank' },
    { code: 'DUPLICATE_ROLL_NUMBER', label: 'Duplicate roll numbers' },
    { code: 'DUPLICATE_PRN', label: 'Duplicate PRNs' },
    { code: 'INVALID_EMAIL', label: 'Invalid emails' },
    { code: 'INVALID_PHONE', label: 'Invalid phone numbers' },
    { code: 'MISSING_INFORMATION', label: 'Other details missing' },
  ];

  readonly uploadStudents = (file: File) => this.api.importStudents(this.classRecordId(), file);
  readonly commitStudents = (importId: string) => this.api.commitStudentImport(this.classRecordId(), importId);
  readonly studentTemplate = () => this.api.studentTemplate(this.classRecordId());

  constructor() {
    this.searchChanges.pipe(debounceTime(250), takeUntilDestroyed(this.destroyRef)).subscribe(() => this.goToPage(0));
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    const id = this.classRecordId();
    this.loading.set(true);
    this.error.set(null);
    forkJoin({
      db: this.api.database(id),
      page: this.api.students(id, { search: this.search.trim() || undefined, filter: this.filter, page: this.pageIndex(), size: this.pageSize }),
      revisions: this.api.revisions(id),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => { this.db.set(r.db); this.page.set(r.page); this.revisions.set(r.revisions); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  goToPage(n: number): void {
    this.pageIndex.set(n);
    this.load();
  }

  errorCount(s: StudentRecord): number { return s.issues.filter(i => i.severity === 'ERROR').length; }
  warningText(s: StudentRecord): string { return s.issues.map(i => i.message).join(' '); }
  errors(r: StudentValidationReport) { return r.issues.filter(i => i.severity === 'ERROR'); }

  onSaved(s: StudentRecord): void {
    const wasEdit = !!this.editing();
    this.editing.set(undefined);
    this.notice.set(`${s.fullName || 'Student'} ${wasEdit ? 'updated' : 'added'}.`);
    this.load();
  }

  onImported(count: number): void {
    this.notice.set(`${count} ${count === 1 ? 'student' : 'students'} imported.`);
    this.load();
  }

  confirmDelete(s: StudentRecord): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.deleteStudent(this.classRecordId(), s.studentId).subscribe({
      next: () => {
        this.busy.set(false);
        this.deleting.set(null);
        this.notice.set(`${s.fullName} deleted.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  exportSheet(): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.exportStudents(this.classRecordId()).subscribe({
      next: f => { this.busy.set(false); saveFile(f); },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  validate(): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.validation(this.classRecordId()).subscribe({
      next: r => { this.busy.set(false); this.report.set(r); },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  finalize(): void {
    const d = this.db();
    if (!d) return;
    this.busy.set(true);
    this.actionError.set(null);
    this.api.finalizeStudents(d.classRecordId, d.version).subscribe({
      next: r => {
        this.busy.set(false);
        this.report.set(null);
        this.notice.set(`Revision ${r.officialRevision} is now the official list. ${r.acceptance.total} faculty ${r.acceptance.total === 1 ? 'member was' : 'members were'} notified.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  startRevision(): void {
    const d = this.db();
    if (!d || !this.reason.trim()) return;
    this.busy.set(true);
    this.actionError.set(null);
    this.api.startRevision(d.classRecordId, d.version, this.reason).subscribe({
      next: r => {
        this.busy.set(false);
        this.revising.set(false);
        this.notice.set(`Revision ${r.revision} is open for editing.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }
}
