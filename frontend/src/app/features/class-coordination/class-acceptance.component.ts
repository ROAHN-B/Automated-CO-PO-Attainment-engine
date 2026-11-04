import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ClassAcceptance, CorrectionRequest, ReviewStatus } from '../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../core/services/class-coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../shared/ui/body-portal.directive';
import { IconComponent } from '../../shared/ui/icon.component';

/** Who has accepted the finalized lists, and what they asked to have corrected (STU-14, STU-15). */
@Component({
  selector: 'app-class-acceptance',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, IconComponent, BodyPortalDirective],
  host: { class: 'block space-y-6' },
  template: `
    @if (loading() && !data()) {
      <div class="skeleton h-72" aria-busy="true" aria-label="Loading acceptance"></div>
    } @else if (error()) { @let e = error()!;
      <div class="alert alert-error" role="alert">
        <app-icon name="alert" class="mt-0.5 h-4 w-4" />
        <div class="flex-1"><p class="font-semibold">Couldn’t load the acceptance status</p><p class="mt-0.5">{{ e.message }}</p></div>
        <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
      </div>
    } @else if (data()) { @let d = data()!;
      @if (notice()) {
        <div class="alert alert-info" role="status"><app-icon name="check" class="mt-0.5 h-4 w-4" [stroke]="2" /><p class="flex-1">{{ notice() }}</p></div>
      }

      <section class="card overflow-hidden" aria-label="Faculty acceptance">
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th class="th">Faculty</th><th class="th">List</th><th class="th">Teaches</th><th class="th">Status</th><th class="th">Workbook uses</th><th class="th">Email</th></tr></thead>
            <tbody>
              @for (r of d.rows; track r.kind + r.faculty.email + r.subjects[0]?.courseCode) {
                <tr>
                  <td class="td"><p class="font-medium text-ink">{{ r.faculty.fullName }}</p><p class="text-[13px] text-ink-muted">{{ r.faculty.email }}</p></td>
                  <td class="td whitespace-nowrap">{{ r.kind === 'CLASS' ? 'Class list' : 'Elective list' }} <span class="tnum text-ink-muted">· rev {{ r.revision }}</span></td>
                  <td class="td min-w-[200px] text-[13px]">@for (s of r.subjects; track s.courseCode) { <p>{{ s.courseName }}</p> }</td>
                  <td class="td whitespace-nowrap">
                    <span class="chip" [ngClass]="chip[r.status]">
                      @if (r.status === 'ACCEPTED') { <app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> }
                      {{ label[r.status] }}
                    </span>
                    @if (r.acceptedAt && r.status === 'ACCEPTED') { <p class="mt-1 text-xs text-ink-muted">{{ r.acceptedAt | date: 'd MMM y' }}</p> }
                  </td>
                  <td class="td tnum whitespace-nowrap">{{ r.acceptedRevision ? 'Revision ' + r.acceptedRevision : '—' }}</td>
                  <td class="td whitespace-nowrap capitalize">{{ r.emailStatus.toLowerCase() }}</td>
                </tr>
              } @empty {
                <tr><td class="td py-10 text-center text-ink-muted" colspan="6">Nobody yet. Faculty appear here once a list is finalized and subjects are allocated.</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="ca-corrections">
        <h3 id="ca-corrections" class="text-[15px] font-semibold text-ink">Correction requests</h3>
        @if (d.corrections.length) {
          <ul class="card mt-3 divide-y divide-line">
            @for (c of d.corrections; track c.correctionId) {
              <li class="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-medium text-ink">{{ c.from.fullName }} <span class="font-normal text-ink-muted">· {{ c.subject?.courseName ?? 'Class list' }} · rev {{ c.revision }} · {{ c.createdAt | date: 'd MMM y' }}</span></p>
                  <p class="mt-1 text-sm text-ink-soft">{{ c.message }}</p>
                  @if (c.resolutionNote) { <p class="mt-1 text-[13px] text-ink-muted">Resolved: {{ c.resolutionNote }}</p> }
                </div>
                @if (c.status === 'OPEN') {
                  <button type="button" class="btn btn-outline btn-sm" (click)="resolving.set(c); note = ''; actionError.set(null)" [attr.aria-label]="'Resolve the request from ' + c.from.fullName">Mark resolved</button>
                } @else {
                  <span class="chip chip-neutral">Resolved</span>
                }
              </li>
            }
          </ul>
        } @else {
          <p class="mt-2 text-sm text-ink-muted">No requests.</p>
        }
      </section>
    }

    @if (resolving(); as c) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || resolving.set(null)">
        <form class="modal max-w-md" role="dialog" aria-modal="true" aria-labelledby="ca-res-title" (click)="$event.stopPropagation()" (ngSubmit)="resolve(c)">
          <div class="p-6">
            <h3 id="ca-res-title" class="font-serif text-2xl font-light text-ink">Resolve this request</h3>
            <p class="mt-3 text-sm text-ink-soft">{{ c.message }}</p>
            <div class="field mt-4">
              <label class="field-label" for="ca-note">How was it resolved?</label>
              <textarea id="ca-note" class="field-textarea" name="note" [(ngModel)]="note" required></textarea>
              <p class="field-help">If the data must change, start a revision on the Students tab too.</p>
            </div>
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="resolving.set(null)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !note.trim()">
              @if (busy()) { <span class="spinner"></span> Saving… } @else { Mark resolved }
            </button>
          </div>
        </form>
      </div>
    }
  `,
})
export class ClassAcceptanceComponent implements OnInit {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classRecordId = input.required<string>();
  readonly data = signal<ClassAcceptance | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<WorkspaceError | null>(null);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly resolving = signal<CorrectionRequest | null>(null);
  note = '';

  readonly label: Record<ReviewStatus, string> = { PENDING: 'Waiting', ACCEPTED: 'Accepted', CORRECTION_REQUESTED: 'Correction asked' };
  readonly chip: Record<ReviewStatus, string> = { PENDING: 'chip-brand', ACCEPTED: 'chip-neutral', CORRECTION_REQUESTED: 'chip-gap' };

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.acceptance(this.classRecordId()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: d => { this.data.set(d); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  resolve(c: CorrectionRequest): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.resolveCorrection(this.classRecordId(), c.correctionId, this.note).subscribe({
      next: () => {
        this.busy.set(false);
        this.resolving.set(null);
        this.notice.set(`Request from ${c.from.fullName} marked resolved.`);
        this.load();
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }
}
