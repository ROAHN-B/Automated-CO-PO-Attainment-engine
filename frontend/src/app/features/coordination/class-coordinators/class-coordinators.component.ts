import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { forkJoin } from 'rxjs';
import { ClassAssignment, ClassCoordinatorBoard, EligibleFaculty } from '../../../core/models/class-coordination.model';
import { AcademicYearOption } from '../../../core/models/coordination.model';
import { ClassCoordinationService } from '../../../core/services/class-coordination.service';
import { CoordinationService } from '../../../core/services/coordination.service';
import { WorkspaceError } from '../../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../../shared/ui/body-portal.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { roman } from '../setup-steps';

type ClassRow = ClassCoordinatorBoard['classes'][number];

/**
 * The departmental Co-ordinator assigns one Class Co-ordinator per class and
 * academic year (API_CONTRACT §21.1). A change adds a record; nothing is overwritten.
 */
@Component({
  selector: 'app-class-coordinators',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, IconComponent, BodyPortalDirective],
  template: `
    <div class="page space-y-6">
      <header class="page-header">
        <div>
          <p class="page-kicker">Coordination{{ board() ? ' · ' + board()!.department.departmentName : '' }}</p>
          <h1 class="page-title">Class Co-ordinators</h1>
          <p class="page-subtitle">One faculty member per class for the academic year, covering both its semesters. They keep their subjects and add the class’s student records.</p>
        </div>
      </header>

      <div class="field w-full sm:w-64">
        <label class="field-label" for="cc-year">Academic year</label>
        <select id="cc-year" class="field-select" [ngModel]="yearId()" (ngModelChange)="yearId.set($event); load()">
          @for (y of years(); track y.academicYearId) {
            <option [value]="y.academicYearId">{{ y.name }}{{ y.isCurrent ? ' (current)' : '' }}</option>
          }
        </select>
      </div>

      @if (notice()) {
        <div class="alert alert-info" role="status">
          <app-icon name="check" class="mt-0.5 h-4 w-4" [stroke]="2" />
          <p class="flex-1">{{ notice() }}</p>
          <button type="button" class="btn btn-ghost btn-icon h-7 w-7" (click)="notice.set(null)" aria-label="Dismiss" title="Dismiss"><app-icon name="close" class="h-4 w-4" /></button>
        </div>
      }

      @if (loading() && !board()) {
        <div class="skeleton h-72" aria-busy="true" aria-label="Loading classes"></div>
      } @else if (error()) { @let e = error()!;
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <div class="flex-1"><p class="font-semibold">Couldn’t load the classes</p><p class="mt-0.5">{{ e.message }}</p></div>
          <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
        </div>
      } @else if (board()) { @let b = board()!;
        <section class="card overflow-hidden" [class.opacity-60]="loading()" [attr.aria-label]="'Classes in ' + b.academicYear.name">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th class="th">Class</th>
                  <th class="th">Semesters</th>
                  <th class="th">Class Co-ordinator</th>
                  <th class="th">Status</th>
                  <th class="th md:sticky md:right-0 md:border-l md:bg-paper-deep"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                @for (c of b.classes; track c.classCode) {
                  <tr>
                    <td class="td font-medium text-ink whitespace-nowrap">{{ c.className }}</td>
                    <td class="td tnum whitespace-nowrap">{{ semesters(c.semesterNumbers) }}</td>
                    <td class="td">
                      @if (c.current; as a) {
                        <p class="font-medium text-ink">{{ a.faculty.fullName }}</p>
                        <p class="text-[13px] text-ink-muted">{{ a.faculty.email }}</p>
                      } @else {
                        <span class="text-ink-muted">Not assigned</span>
                      }
                    </td>
                    <td class="td whitespace-nowrap">
                      @if (c.current; as a) {
                        <span class="chip chip-neutral"><app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> Assigned</span>
                        <p class="mt-1 text-xs text-ink-muted">Email {{ emailLabel[a.email.status] }}, {{ a.email.sentAt | date: 'd MMM y' }}</p>
                      } @else {
                        <span class="chip chip-brand">Needs assigning</span>
                      }
                    </td>
                    <td class="td md:sticky md:right-0 md:border-l md:border-line-soft md:bg-surface">
                      <div class="flex justify-end gap-1 whitespace-nowrap">
                        @if (c.current; as a) {
                          <button type="button" class="btn btn-ghost btn-sm" (click)="viewing.set(a)" [attr.aria-label]="'See the email sent to ' + a.faculty.fullName">See email</button>
                          <button type="button" class="btn btn-outline btn-sm" (click)="openAssign(c)" [attr.aria-label]="'Change the Class Co-ordinator of ' + c.className">Change</button>
                        } @else {
                          <button type="button" class="btn btn-primary btn-sm" (click)="openAssign(c)" [attr.aria-label]="'Assign a Class Co-ordinator to ' + c.className">Assign</button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="cc-history">
          <h2 id="cc-history" class="text-[15px] font-semibold text-ink">Assignment history</h2>
          <p class="mt-1 text-sm text-ink-muted">Every assignment in every academic year. Changing one never overwrites the earlier record.</p>
          <div class="card mt-3 overflow-hidden">
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th class="th">Academic year</th>
                    <th class="th">Class</th>
                    <th class="th">Class Co-ordinator</th>
                    <th class="th">From</th>
                    <th class="th">Until</th>
                    <th class="th">Status</th>
                  </tr>
                </thead>
                <tbody>
                  @for (a of history(); track a.assignmentId) {
                    <tr>
                      <td class="td tnum whitespace-nowrap">{{ a.academicYear.name }}</td>
                      <td class="td whitespace-nowrap">{{ a.className }} <span class="text-[13px] text-ink-muted">· {{ semesters(a.semesterNumbers) }}</span></td>
                      <td class="td">
                        <p class="font-medium text-ink">{{ a.faculty.fullName }}</p>
                        <p class="text-[13px] text-ink-muted">{{ a.faculty.email }}</p>
                      </td>
                      <td class="td tnum whitespace-nowrap">{{ a.assignedAt | date: 'd MMM y' }}</td>
                      <td class="td tnum whitespace-nowrap">{{ a.replacedAt ? (a.replacedAt | date: 'd MMM y') : '—' }}</td>
                      <td class="td"><span class="chip" [ngClass]="historyLabel(a) === 'Current' ? 'chip-brand' : 'chip-neutral'">{{ historyLabel(a) }}</span></td>
                    </tr>
                  } @empty {
                    <tr><td class="td py-8 text-center text-ink-muted" colspan="6">No assignments yet.</td></tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
        </section>
      }
    </div>

    @if (assigning(); as c) {
      <div class="modal-backdrop" appBodyPortal (click)="saving() || assigning.set(null)">
        <div class="modal max-w-lg" role="dialog" aria-modal="true" aria-labelledby="cc-assign-title" (click)="$event.stopPropagation()">
          <div class="p-6">
            <h3 id="cc-assign-title" class="font-serif text-2xl font-light text-ink">{{ c.current ? 'Change' : 'Assign' }} the Class Co-ordinator</h3>
            <p class="mt-2 text-sm text-ink-soft">{{ c.className }}, {{ board()?.academicYear?.name }}, {{ semesters(c.semesterNumbers) }}.</p>
            <div class="field mt-5">
              <label class="field-label" for="cc-faculty">Faculty member</label>
              <select id="cc-faculty" class="field-select" [(ngModel)]="facultyId">
                <option value="">Choose…</option>
                @for (f of eligible(); track f.userId) {
                  <option [value]="f.userId" [disabled]="f.userId === c.current?.faculty?.userId">
                    {{ f.fullName }}{{ f.coordinatedClasses.length ? ' (already ' + f.coordinatedClasses.join(', ') + ')' : '' }}{{ f.userId === c.current?.faculty?.userId ? ' (current)' : '' }}
                  </option>
                }
              </select>
              <p class="field-help">Only active faculty of your department. You can’t assign yourself.</p>
            </div>
            <p class="mt-4 text-sm text-ink-soft">
              They’re emailed the class, academic year, semesters and their responsibilities.
              @if (c.current) { {{ c.current.faculty.fullName }} is told about the change, and stays in the history. The class’s student records stay with the class. }
            </p>
            @if (actionError()) {
              <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div>
            }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="saving()" (click)="assigning.set(null)">Cancel</button>
            <button type="button" class="btn btn-primary" [disabled]="saving() || !facultyId" (click)="assign(c)">
              @if (saving()) { <span class="spinner"></span> Assigning… } @else { Assign and email }
            </button>
          </div>
        </div>
      </div>
    }

    @if (viewing(); as a) {
      <div class="modal-backdrop" appBodyPortal (click)="viewing.set(null)">
        <div class="modal max-w-xl" role="dialog" aria-modal="true" aria-labelledby="cc-email-title" (click)="$event.stopPropagation()">
          <div class="p-6">
            <h3 id="cc-email-title" class="font-serif text-2xl font-light text-ink">Email to {{ a.faculty.fullName }}</h3>
            <p class="mt-2 text-sm font-medium text-ink">{{ a.email.subjectLine }}</p>
            <p class="mt-1 text-[13px] text-ink-muted">To {{ a.faculty.email }} · {{ emailLabel[a.email.status] }} · {{ a.email.sentAt | date: 'd MMM y, h:mm a' }}</p>
            <pre class="mt-4 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-paper-deep p-4 font-sans text-sm text-ink-soft">{{ a.email.body }}</pre>
            @if (actionError()) {
              <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div>
            }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="saving()" (click)="resend(a)">
              @if (saving()) { <span class="spinner"></span> Sending… } @else { Send again }
            </button>
            <button type="button" class="btn btn-primary" (click)="viewing.set(null)">Close</button>
          </div>
        </div>
      </div>
    }
  `,
})
export class ClassCoordinatorsComponent {
  private readonly api = inject(ClassCoordinationService);
  private readonly coordination = inject(CoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly years = signal<AcademicYearOption[]>([]);
  readonly yearId = signal('');
  readonly board = signal<ClassCoordinatorBoard | null>(null);
  readonly history = signal<ClassAssignment[]>([]);
  readonly eligible = signal<EligibleFaculty[]>([]);
  readonly loading = signal(true);
  readonly error = signal<WorkspaceError | null>(null);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly saving = signal(false);
  readonly assigning = signal<ClassRow | null>(null);
  readonly viewing = signal<ClassAssignment | null>(null);
  facultyId = '';

  readonly emailLabel: Record<ClassAssignment['email']['status'], string> = { QUEUED: 'queued', SENT: 'sent', FAILED: 'failed' };

  constructor() {
    this.coordination.academicYears().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ys => {
        this.years.set(ys);
        this.yearId.set(ys.find(y => y.isCurrent)?.academicYearId ?? ys[0]?.academicYearId ?? '');
        this.load();
      },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    forkJoin({ board: this.api.board(this.yearId()), history: this.api.history() })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: ({ board, history }) => { this.board.set(board); this.history.set(history); this.loading.set(false); },
        error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
      });
  }

  semesters(ns: number[]): string { return `Semesters ${ns.map(roman).join(' and ')}`; }

  /** The server says which is active and whether the year is current; this only names the combination. */
  historyLabel(a: ClassAssignment): string {
    if (a.status === 'REPLACED') return 'Replaced';
    return a.isCurrentYear ? 'Current' : 'Earlier year';
  }

  openAssign(c: ClassRow): void {
    this.facultyId = '';
    this.actionError.set(null);
    this.assigning.set(c);
    this.api.eligibleFaculty(this.yearId()).subscribe({
      next: list => this.eligible.set(list),
      error: (e: WorkspaceError) => this.actionError.set(e.message),
    });
  }

  assign(c: ClassRow): void {
    this.saving.set(true);
    this.actionError.set(null);
    this.api.assign({ academicYearId: this.yearId(), classCode: c.classCode, facultyUserId: this.facultyId }).subscribe({
      next: a => {
        this.saving.set(false);
        this.assigning.set(null);
        this.notice.set(`${a.faculty.fullName} is now the Class Co-ordinator of ${a.className}. An email is on its way to ${a.faculty.email}.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.saving.set(false); this.actionError.set(e.message); },
    });
  }

  resend(a: ClassAssignment): void {
    this.saving.set(true);
    this.actionError.set(null);
    this.api.resendAssignmentEmail(a.assignmentId).subscribe({
      next: updated => {
        this.saving.set(false);
        this.viewing.set(null);
        this.notice.set(`Email sent again to ${updated.faculty.email}.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.saving.set(false); this.actionError.set(e.message); },
    });
  }
}
