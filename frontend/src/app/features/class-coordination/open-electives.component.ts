import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, computed, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ElectiveBoard, ElectiveOption, ElectiveSlot, ElectiveStudentRow } from '../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../core/services/class-coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../shared/ui/body-portal.directive';
import { IconComponent } from '../../shared/ui/icon.component';
import { saveFile } from '../coordination/faculty/save-file';
import { roman } from '../coordination/setup-steps';
import { SheetImportDialogComponent } from './sheet-import-dialog.component';

/**
 * Which student takes which elective (API_CONTRACT §21.3). Electives come from the
 * coordinator's load distribution and students from the official list; the Class
 * Co-ordinator sets the choices and each elective's rule. Counts come from the server.
 */
@Component({
  selector: 'app-open-electives',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, IconComponent, BodyPortalDirective, SheetImportDialogComponent],
  host: { class: 'block space-y-6' },
  template: `
    @if (loading() && !board()) {
      <div class="skeleton h-80" aria-busy="true" aria-label="Loading electives"></div>
    } @else if (error()) { @let e = error()!;
      @if (e.status === 409) {
        <div class="card empty-state py-12">
          <app-icon name="lock" class="h-6 w-6 text-ink-muted" />
          <p class="empty-title">Not open yet</p>
          <p class="empty-text">{{ e.message }}</p>
        </div>
      } @else {
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <div class="flex-1"><p class="font-semibold">Couldn’t load the electives</p><p class="mt-0.5">{{ e.message }}</p></div>
          <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
        </div>
      }
    } @else if (board()) { @let b = board()!;

      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p class="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
            <span class="chip" [ngClass]="b.status === 'FINALIZED' ? 'chip-neutral' : 'chip-brand'">
              @if (b.status === 'FINALIZED') { <app-icon name="lock" class="h-3 w-3" /> Finalized } @else if (b.officialRevision) { Revision in progress } @else { Draft }
            </span>
            Based on student records revision {{ b.studentRevision }}: {{ b.strength }} students.
          </p>
          @if (b.officialRevision) {
            <p class="mt-1 text-[13px] text-ink-muted">Revision {{ b.officialRevision }} finalized by {{ b.finalizedBy }} on {{ b.finalizedAt | date: 'd MMM y' }}. Faculty use it until a newer one is finalized.</p>
          }
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn btn-outline" [disabled]="busy()" (click)="exportList()"><app-icon name="download" class="h-4 w-4" /> Export to Excel</button>
          @if (b.status === 'DRAFT') {
            <button type="button" class="btn btn-outline" (click)="importing.set(true)"><app-icon name="upload" class="h-4 w-4" /> Import from Excel</button>
            <button type="button" class="btn btn-primary" [disabled]="busy() || !b.canFinalize" (click)="confirming.set(true); actionError.set(null)"><app-icon name="lock" class="h-4 w-4" /> Finalize and notify faculty</button>
          } @else {
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="revise()">Start a revision</button>
          }
        </div>
      </div>

      @if (notice()) {
        <div class="alert alert-info" role="status">
          <app-icon name="check" class="mt-0.5 h-4 w-4" [stroke]="2" />
          <p class="flex-1">{{ notice() }}</p>
          <button type="button" class="btn btn-ghost btn-icon h-7 w-7" (click)="notice.set(null)" aria-label="Dismiss" title="Dismiss"><app-icon name="close" class="h-4 w-4" /></button>
        </div>
      }
      @if (actionError() && !confirming()) {
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <p class="flex-1">{{ actionError() }}</p>
          <button type="button" class="btn btn-ghost btn-icon h-7 w-7" (click)="actionError.set(null)" aria-label="Dismiss" title="Dismiss"><app-icon name="close" class="h-4 w-4" /></button>
        </div>
      }

      @if (shownIssues().length) {
        <section class="card p-5" aria-label="Allocation checks">
          <h3 class="text-[15px] font-semibold text-ink">{{ errorIssues(b) ? errorIssues(b) + ' to fix before finalizing' : 'Worth checking' }}</h3>
          <ul class="mt-2 space-y-1.5 text-sm">
            @for (i of shownIssues(); track i.code + (i.slotKey ?? '')) {
              <li class="flex items-start gap-2" [ngClass]="i.severity === 'ERROR' ? 'text-gap' : 'text-ink-soft'">
                <app-icon [name]="i.severity === 'ERROR' ? 'alert' : 'clock'" class="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{{ i.message }}</span>
              </li>
            }
          </ul>
        </section>
      }

      @if (b.slots.length) {
        <div class="field w-full sm:w-96">
          <label class="field-label" for="oe-slot">Elective</label>
          <select id="oe-slot" class="field-select" [ngModel]="slotKey()" (ngModelChange)="chooseSlot($event)">
            @for (s of b.slots; track s.slotKey) {
              <option [value]="s.slotKey">Sem {{ roman(s.semesterNumber) }} · {{ s.slotName }}</option>
            }
          </select>
        </div>
      }

      @if (slot(); as s) {
        <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          @for (o of s.options; track o.subjectKey) {
            <article class="card p-5">
              <p class="font-mono text-[13px] text-ink-soft">{{ o.course.courseCode }}</p>
              <h3 class="mt-1 text-[15px] font-semibold text-ink">{{ o.course.courseName }}</h3>
              <p class="mt-3 font-serif text-[32px] font-light leading-none tnum text-ink">{{ o.strength }}</p>
              <p class="mt-1 text-[13px] text-ink-muted">{{ o.strength === 1 ? 'student' : 'students' }}</p>
              <p class="mt-3 text-[13px] text-ink-soft">
                @if (o.faculty.length) { {{ facultyNames(o) }} } @else { <span class="text-ink-muted">No faculty allocated yet</span> }
              </p>
              <div class="mt-4 flex flex-wrap gap-2">
                <button type="button" class="btn btn-ghost btn-sm" (click)="filter = o.subjectKey" [attr.aria-label]="'Show the students of ' + o.course.courseName">Show list</button>
                <button type="button" class="btn btn-ghost btn-sm" [disabled]="busy()" (click)="exportList(o.subjectKey)" [attr.aria-label]="'Export the students of ' + o.course.courseName">Export</button>
              </div>
            </article>
          }
        </div>

        <section class="card p-5" aria-label="Choice rule">
          <div class="flex flex-wrap items-end gap-4">
            <div class="field w-32">
              <label class="field-label" for="oe-min">Fewest choices</label>
              <input id="oe-min" type="number" min="0" class="field-input h-10" [disabled]="b.status !== 'DRAFT'" [(ngModel)]="minChoices" />
            </div>
            <div class="field w-32">
              <label class="field-label" for="oe-max">Most choices</label>
              <input id="oe-max" type="number" min="1" class="field-input h-10" [disabled]="b.status !== 'DRAFT'" [(ngModel)]="maxChoices" />
            </div>
            @if (b.status === 'DRAFT') {
              <button type="button" class="btn btn-outline" [disabled]="busy()" (click)="saveRule(s)">Save rule</button>
            }
            <p class="min-w-[220px] flex-1 text-sm text-ink-soft">
              <span class="tnum">{{ s.allocatedStudents }}</span> of <span class="tnum">{{ b.strength }}</span> students have a choice,
              <span class="tnum">{{ s.unallocatedStudents }}</span> still need one. Set the fewest to 0 if this elective is optional.
            </p>
          </div>
        </section>

        <div class="flex flex-wrap items-center gap-3">
          <div class="field w-full sm:w-72">
            <label class="sr-only" for="oe-filter">Show</label>
            <select id="oe-filter" class="field-select h-10" [(ngModel)]="filter">
              <option value="ALL">All students</option>
              <option value="NONE">Without enough choices</option>
              <option value="TOO_MANY">With too many choices</option>
              @for (o of s.options; track o.subjectKey) { <option [value]="o.subjectKey">{{ o.course.courseName }}</option> }
            </select>
          </div>
          <div class="field w-full sm:w-64">
            <label class="sr-only" for="oe-search">Search students</label>
            <input id="oe-search" type="search" class="field-input h-10" placeholder="Search by name, roll number or PRN" [(ngModel)]="search" />
          </div>
        </div>

        <section class="card overflow-hidden" aria-label="Student choices">
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th class="th">Roll number</th><th class="th">Student</th><th class="th">PRN</th><th class="th">Choice</th></tr></thead>
              <tbody>
                @for (r of shownRows(); track r.studentId) {
                  <tr>
                    <td class="td tnum whitespace-nowrap font-medium text-ink">{{ r.rollNumber }}</td>
                    <td class="td whitespace-nowrap">{{ r.fullName }}</td>
                    <td class="td tnum whitespace-nowrap">{{ r.prn }}</td>
                    <td class="td min-w-[280px]">
                      <div class="flex flex-wrap gap-1.5" role="group" [attr.aria-label]="'Choices for ' + r.fullName">
                        @for (o of s.options; track o.subjectKey) {
                          @let on = r.subjectKeys.includes(o.subjectKey);
                          <button type="button" class="inline-flex h-8 items-center gap-1 rounded-full border px-3 text-[13px] font-medium transition-colors duration-micro"
                                  [ngClass]="on ? 'border-ink bg-ink text-white' : 'border-ink/45 text-ink hover:bg-paper-deep'"
                                  [disabled]="b.status !== 'DRAFT'" [class.cursor-not-allowed]="b.status !== 'DRAFT'" [class.opacity-70]="b.status !== 'DRAFT' && !on"
                                  [attr.aria-pressed]="on" [title]="o.course.courseName" (click)="toggle(s, r, o.subjectKey)">
                            @if (on) { <app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> }
                            {{ o.course.courseCode }}
                          </button>
                        }
                      </div>
                      @if (r.subjectKeys.length > s.rule.maxChoices) { <p class="mt-1 text-xs text-gap">More than {{ s.rule.maxChoices }} {{ s.rule.maxChoices === 1 ? 'choice' : 'choices' }}.</p> }
                    </td>
                  </tr>
                } @empty {
                  <tr><td class="td py-10 text-center text-ink-muted" colspan="4">No students match.</td></tr>
                }
              </tbody>
            </table>
          </div>
          <div class="border-t border-line px-4 py-3 text-[13px] text-ink-muted">{{ shownRows().length }} of {{ rows().length }} students</div>
        </section>
      }
    }

    @if (importing()) {
      <app-sheet-import-dialog heading="Import elective choices from Excel"
                               help="One row per choice: roll number, PRN and the course code. Each row must match the official list. A student in the file gets exactly the choices the file lists for that elective."
                               [upload]="uploadElectives" [commit]="commitElectives" [template]="electiveTemplate"
                               (imported)="onImported($event.imported)" (closed)="importing.set(false)" />
    }

    @if (confirming()) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || confirming.set(false)">
        <div class="modal max-w-md" role="dialog" aria-modal="true" aria-labelledby="oe-final-title" (click)="$event.stopPropagation()">
          <div class="p-6">
            <h3 id="oe-final-title" class="font-serif text-2xl font-light text-ink">Finalize the elective lists?</h3>
            <p class="mt-3 text-sm leading-relaxed text-ink-soft">Each elective’s faculty get a notification and an email with only their own students, and accept the list before it reaches their workbook. The allocations lock until you start a revision.</p>
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="confirming.set(false)">Cancel</button>
            <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="finalize()">
              @if (busy()) { <span class="spinner"></span> Finalizing… } @else { Finalize and notify }
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class OpenElectivesComponent implements OnInit {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classRecordId = input.required<string>();

  readonly board = signal<ElectiveBoard | null>(null);
  readonly rows = signal<ElectiveStudentRow[]>([]);
  readonly slotKey = signal('');
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<WorkspaceError | null>(null);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly importing = signal(false);
  readonly confirming = signal(false);

  private readonly filterValue = signal('ALL');
  private readonly searchValue = signal('');
  get filter(): string { return this.filterValue(); }
  set filter(v: string) { this.filterValue.set(v); }
  get search(): string { return this.searchValue(); }
  set search(v: string) { this.searchValue.set(v); }
  minChoices = 1;
  maxChoices = 1;

  readonly roman = roman;
  readonly slot = computed(() => this.board()?.slots.find(s => s.slotKey === this.slotKey()) ?? null);
  /** Everything blocking, plus the warnings about the elective on screen, so the list stays short. */
  readonly shownIssues = computed(() => (this.board()?.issues ?? []).filter(i => i.severity === 'ERROR' || !i.slotKey || i.slotKey === this.slotKey()));
  /** Narrows what the server returned; the server's counts stay the record. */
  readonly shownRows = computed(() => {
    const s = this.slot();
    const f = this.filterValue();
    const term = this.searchValue().trim().toLowerCase();
    return this.rows()
      .filter(r => f === 'ALL' || (f === 'NONE' ? !!s && r.subjectKeys.length < s.rule.minChoices : f === 'TOO_MANY' ? !!s && r.subjectKeys.length > s.rule.maxChoices : r.subjectKeys.includes(f)))
      .filter(r => !term || r.fullName.toLowerCase().includes(term) || r.rollNumber.toLowerCase().includes(term) || r.prn.toLowerCase().includes(term));
  });

  readonly uploadElectives = (file: File) => this.api.importElectives(this.classRecordId(), file);
  readonly commitElectives = (importId: string) => this.api.commitElectiveImport(this.classRecordId(), importId);
  readonly electiveTemplate = () => this.api.electiveTemplate(this.classRecordId());

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.electives(this.classRecordId()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: b => {
        this.board.set(b);
        this.loading.set(false);
        if (!b.slots.some(s => s.slotKey === this.slotKey()) && b.slots.length) this.chooseSlot(b.slots[0].slotKey);
        else if (this.slotKey()) this.loadRows();
      },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  chooseSlot(key: string): void {
    this.slotKey.set(key);
    this.filterValue.set('ALL');
    const s = this.slot();
    if (s) { this.minChoices = s.rule.minChoices; this.maxChoices = s.rule.maxChoices; }
    this.loadRows();
  }

  private loadRows(): void {
    this.api.electiveStudents(this.classRecordId(), this.slotKey()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => this.rows.set(r),
      error: (e: WorkspaceError) => this.actionError.set(e.message),
    });
  }

  private refreshBoard(): void {
    this.api.electives(this.classRecordId()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: b => this.board.set(b),
      error: (e: WorkspaceError) => this.actionError.set(e.message),
    });
  }

  errorIssues(b: ElectiveBoard): number { return b.issues.filter(i => i.severity === 'ERROR').length; }
  facultyNames(o: ElectiveOption): string { return o.faculty.map(f => f.fullName).join(', '); }

  /** With one choice allowed, a click swaps it; the server still checks the rule when finalizing. */
  toggle(s: ElectiveSlot, r: ElectiveStudentRow, subjectKey: string): void {
    const on = r.subjectKeys.includes(subjectKey);
    const next = on ? r.subjectKeys.filter(k => k !== subjectKey) : s.rule.maxChoices === 1 ? [subjectKey] : [...r.subjectKeys, subjectKey];
    this.rows.update(list => list.map(x => x.studentId === r.studentId ? { ...x, subjectKeys: next } : x));
    this.api.setElectiveChoices(this.classRecordId(), s.slotKey, r.studentId, next).subscribe({
      next: () => this.refreshBoard(),
      error: (e: WorkspaceError) => {
        this.rows.update(list => list.map(x => x.studentId === r.studentId ? r : x));
        this.actionError.set(e.message);
      },
    });
  }

  saveRule(s: ElectiveSlot): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.setElectiveRule(this.classRecordId(), s.slotKey, { minChoices: Number(this.minChoices), maxChoices: Number(this.maxChoices) }).subscribe({
      next: b => { this.busy.set(false); this.board.set(b); this.notice.set(`Rule saved for ${s.slotName}.`); },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  exportList(subjectKey?: string): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.exportElectives(this.classRecordId(), subjectKey).subscribe({
      next: f => { this.busy.set(false); saveFile(f); },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  onImported(count: number): void {
    this.notice.set(`${count} ${count === 1 ? 'choice' : 'choices'} imported.`);
    this.load();
  }

  finalize(): void {
    const b = this.board();
    if (!b) return;
    this.busy.set(true);
    this.actionError.set(null);
    this.api.finalizeElectives(b.classRecordId, b.version).subscribe({
      next: r => {
        this.busy.set(false);
        this.confirming.set(false);
        this.board.set(r);
        this.notice.set(`Revision ${r.officialRevision} of the elective lists is final. Each elective’s faculty have been notified.`);
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }

  revise(): void {
    const b = this.board();
    if (!b) return;
    this.busy.set(true);
    this.actionError.set(null);
    this.api.reviseElectives(b.classRecordId, b.version).subscribe({
      next: r => { this.busy.set(false); this.board.set(r); this.notice.set(`Revision ${r.revision} is open for editing.`); },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }
}
