import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ReviewStatus, StudentRecordReview } from '../../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../../core/services/class-coordination.service';
import { WorkspaceError } from '../../../core/services/faculty-workspace.service';
import { IconComponent } from '../../../shared/ui/icon.component';

/** The finalized student lists for what this faculty member teaches (SRF-1). */
@Component({
  selector: 'app-student-reviews',
  standalone: true,
  imports: [DatePipe, NgClass, RouterLink, IconComponent],
  template: `
    <div class="page space-y-6">
      <header class="page-header">
        <div>
          <p class="page-kicker">Faculty</p>
          <h1 class="page-title">Student records</h1>
          <p class="page-subtitle">The official lists from each Class Co-ordinator. Accept one and your workbook uses it; you never keep your own copy.</p>
        </div>
      </header>

      @if (loading()) {
        <div class="skeleton h-64" aria-busy="true" aria-label="Loading student records"></div>
      } @else if (error()) { @let e = error()!;
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <div class="flex-1"><p class="font-semibold">Couldn’t load the student records</p><p class="mt-0.5">{{ e.message }}</p></div>
          <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
        </div>
      } @else {
        <ul class="grid gap-4 md:grid-cols-2">
          @for (r of reviews(); track r.reviewId) {
            <li class="card-interactive flex flex-col">
              <a [routerLink]="[r.reviewId]" class="block flex-1 px-6 py-5">
                <div class="flex items-start justify-between gap-3">
                  <span class="text-[13px] font-medium text-ink-soft">{{ r.kind === 'CLASS' ? 'Class list' : 'Elective list' }}</span>
                  <span class="chip" [ngClass]="chip[r.status]">
                    @if (r.status === 'ACCEPTED') { <app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> }
                    {{ label[r.status] }}
                  </span>
                </div>
                <h2 class="mt-2 font-serif text-[24px] font-light leading-tight text-ink">{{ r.className }}, {{ r.academicYear.name }}</h2>
                <p class="mt-1 text-sm text-ink-soft">{{ subjectNames(r) }}</p>
                <p class="mt-3 text-[13px] text-ink-muted">Revision {{ r.revision }} · {{ r.strength }} students · finalized {{ r.finalizedAt | date: 'd MMM y' }}</p>
                @if (r.acceptedRevision && r.acceptedRevision !== r.revision) {
                  <p class="mt-1 text-[13px] font-medium text-brand">Your workbook is still on revision {{ r.acceptedRevision }}.</p>
                }
              </a>
              <div class="border-t border-line px-6 py-3">
                <a [routerLink]="[r.reviewId]" class="link-accent text-sm">{{ r.status === 'ACCEPTED' ? 'View the list' : 'Review and accept' }} <app-icon name="arrowRight" class="h-3.5 w-3.5" /></a>
              </div>
            </li>
          } @empty {
            <li class="card empty-state py-14 md:col-span-2">
              <app-icon name="inbox" class="h-6 w-6 text-ink-muted" />
              <p class="empty-title">Nothing to review</p>
              <p class="empty-text">You’ll be notified here and by email when a Class Co-ordinator finalizes a list for a class you teach.</p>
            </li>
          }
        </ul>
      }
    </div>
  `,
})
export class StudentReviewsComponent {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly reviews = signal<StudentRecordReview[]>([]);
  readonly loading = signal(true);
  readonly error = signal<WorkspaceError | null>(null);

  readonly label: Record<ReviewStatus, string> = { PENDING: 'Waiting for you', ACCEPTED: 'Accepted', CORRECTION_REQUESTED: 'Correction asked' };
  readonly chip: Record<ReviewStatus, string> = { PENDING: 'chip-brand', ACCEPTED: 'chip-neutral', CORRECTION_REQUESTED: 'chip-gap' };

  constructor() { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.myReviews().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => { this.reviews.set(r); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  subjectNames(r: StudentRecordReview): string { return r.subjects.map(s => s.courseName).join(', '); }
}
