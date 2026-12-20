import { DatePipe, NgClass } from '@angular/common';
import { Component, DestroyRef, inject, input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, debounceTime, forkJoin } from 'rxjs';
import { Page } from '../../../core/models/common.model';
import { ReviewStatus, RosterStudent, StudentRecordReview } from '../../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../../core/services/class-coordination.service';
import { WorkspaceError } from '../../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../../shared/ui/body-portal.directive';
import { IconComponent } from '../../../shared/ui/icon.component';

/**
 * Review one finalized list: accept it for the workbook, or ask for a correction
 * (SRF-2 to SRF-5). Read-only: the Class Co-ordinator owns the data.
 */
@Component({
  selector: 'app-student-review',
  standalone: true,
  imports: [DatePipe, NgClass, FormsModule, RouterLink, IconComponent, BodyPortalDirective],
  template: `
    <div class="page space-y-6">
      <a routerLink="/faculty/student-records" class="inline-flex items-center gap-1 text-[13px] font-medium text-ink-soft underline decoration-line underline-offset-[3px] hover:text-ink hover:decoration-current">
        <app-icon name="chevronLeft" class="h-3.5 w-3.5" /> All student records
      </a>

      @if (loading() && !review()) {
        <div class="skeleton h-80" aria-busy="true" aria-label="Loading the list"></div>
      } @else if (error()) { @let e = error()!;
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <div class="flex-1"><p class="font-semibold">Couldn’t open this list</p><p class="mt-0.5">{{ e.message }}</p></div>
          <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
        </div>
      } @else if (review()) { @let r = review()!;
        <header class="page-header">
          <div>
            <p class="page-kicker">{{ r.kind === 'CLASS' ? 'Class list' : 'Elective list' }}</p>
            <h1 class="page-title">{{ r.className }}, {{ r.academicYear.name }}</h1>
            <p class="page-subtitle">{{ subjectNames(r) }}. Revision {{ r.revision }}, {{ r.strength }} students, finalized by {{ r.finalizedBy }} on {{ r.finalizedAt | date: 'd MMM y' }}.</p>
          </div>
        </header>

        @if (notice()) {
          <div class="alert alert-info" role="status"><app-icon name="check" class="mt-0.5 h-4 w-4" [stroke]="2" /><p class="flex-1">{{ notice() }}</p></div>
        }
        @if (actionError() && !correcting()) {
          <div class="alert alert-error" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p class="flex-1">{{ actionError() }}</p></div>
        }

        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-5">
          <div>
            <span class="chip" [ngClass]="chip[r.status]">
              @if (r.status === 'ACCEPTED') { <app-icon name="check" class="h-3 w-3" [stroke]="2.5" /> }
              {{ label[r.status] }}
            </span>
            <p class="mt-2 text-sm text-ink-soft">
              @if (r.status === 'ACCEPTED') { Your workbook uses this revision. Accepted {{ r.acceptedAt | date: 'd MMM y' }}. }
              @else if (r.acceptedRevision) { Your workbook is still on revision {{ r.acceptedRevision }}. Accept revision {{ r.revision }} to move it onto this list. }
              @else { Check the list. Accepting it puts these students into your workbook. }
            </p>
          </div>
          @if (r.status !== 'ACCEPTED') {
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn btn-outline" [disabled]="busy()" (click)="correcting.set(true); message = ''; actionError.set(null)">Request a correction</button>
              <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="accept(r)">
                @if (busy()) { <span class="spinner"></span> Accepting… } @else { <app-icon name="check" class="h-4 w-4" /> Accept revision {{ r.revision }} }
              </button>
            </div>
          } @else {
            <button type="button" class="btn btn-ghost" (click)="correcting.set(true); message = ''; actionError.set(null)">Request a correction</button>
          }
        </div>

        @if (r.myCorrections.length) {
          <section aria-label="Your correction requests" class="card divide-y divide-line">
            @for (c of r.myCorrections; track c.correctionId) {
              <div class="px-5 py-4 text-sm">
                <p class="flex flex-wrap items-center gap-2 font-medium text-ink">
                  Revision {{ c.revision }}, {{ c.createdAt | date: 'd MMM y' }}
                  <span class="chip" [ngClass]="c.status === 'OPEN' ? 'chip-brand' : 'chip-neutral'">{{ c.status === 'OPEN' ? 'Open' : 'Resolved' }}</span>
                </p>
                <p class="mt-1 text-ink-soft">{{ c.message }}</p>
                @if (c.resolutionNote) { <p class="mt-1 text-[13px] text-ink-muted">Reply: {{ c.resolutionNote }}</p> }
              </div>
            }
          </section>
        }

        <div class="field w-full sm:w-80">
          <label class="sr-only" for="rv-search">Search students</label>
          <input id="rv-search" type="search" class="field-input h-10" placeholder="Search by name, roll number or PRN" [(ngModel)]="search" (ngModelChange)="searchChanges.next()" />
        </div>

        @if (page(); as p) {
          <section class="card overflow-hidden" [class.opacity-60]="loading()" aria-label="Students on this list">
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th class="th">Roll number</th><th class="th">PRN</th><th class="th">Student</th><th class="th">Email</th></tr></thead>
                <tbody>
                  @for (s of p.content; track s.studentId) {
                    <tr>
                      <td class="td tnum whitespace-nowrap font-medium text-ink">{{ s.rollNumber }}</td>
                      <td class="td tnum whitespace-nowrap">{{ s.prn }}</td>
                      <td class="td whitespace-nowrap">{{ s.fullName }}</td>
                      <td class="td whitespace-nowrap">{{ s.email }}</td>
                    </tr>
                  } @empty {
                    <tr><td class="td py-10 text-center text-ink-muted" colspan="4">No students match.</td></tr>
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
    </div>

    @if (correcting()) {
      <div class="modal-backdrop" appBodyPortal (click)="busy() || correcting.set(false)">
        <form class="modal max-w-md" role="dialog" aria-modal="true" aria-labelledby="rv-cor-title" (click)="$event.stopPropagation()" (ngSubmit)="requestCorrection()">
          <div class="p-6">
            <h3 id="rv-cor-title" class="font-serif text-2xl font-light text-ink">Request a correction</h3>
            <p class="mt-3 text-sm text-ink-soft">The Class Co-ordinator sees this with your name. Mention the roll numbers it’s about.</p>
            <div class="field mt-4">
              <label class="field-label" for="rv-msg">What needs correcting?</label>
              <textarea id="rv-msg" class="field-textarea" name="message" maxlength="1000" [(ngModel)]="message" required></textarea>
            </div>
            @if (actionError()) { <div class="alert alert-error mt-4" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ actionError() }}</p></div> }
          </div>
          <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
            <button type="button" class="btn btn-ghost" [disabled]="busy()" (click)="correcting.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !message.trim()">
              @if (busy()) { <span class="spinner"></span> Sending… } @else { Send request }
            </button>
          </div>
        </form>
      </div>
    }
  `,
})
export class StudentReviewComponent implements OnInit {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reviewId = inject(ActivatedRoute).snapshot.paramMap.get('reviewId') ?? '';

  readonly review = signal<StudentRecordReview | null>(null);
  readonly page = signal<Page<RosterStudent> | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal<WorkspaceError | null>(null);
  readonly notice = signal<string | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly correcting = signal(false);
  private readonly pageIndex = signal(0);
  readonly searchChanges = new Subject<void>();
  search = '';
  message = '';

  readonly label: Record<ReviewStatus, string> = { PENDING: 'Waiting for you', ACCEPTED: 'Accepted', CORRECTION_REQUESTED: 'Correction asked' };
  readonly chip: Record<ReviewStatus, string> = { PENDING: 'chip-brand', ACCEPTED: 'chip-neutral', CORRECTION_REQUESTED: 'chip-gap' };

  constructor() {
    this.searchChanges.pipe(debounceTime(250), takeUntilDestroyed(this.destroyRef)).subscribe(() => this.goToPage(0));
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    forkJoin({
      review: this.api.myReview(this.reviewId),
      page: this.api.reviewStudents(this.reviewId, { search: this.search.trim() || undefined, page: this.pageIndex(), size: 25 }),
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => { this.review.set(r.review); this.page.set(r.page); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  goToPage(n: number): void {
    this.pageIndex.set(n);
    this.load();
  }

  subjectNames(r: StudentRecordReview): string { return r.subjects.map(s => s.courseName).join(', '); }

  accept(r: StudentRecordReview): void {
    this.busy.set(true);
    this.actionError.set(null);
    this.api.acceptReview(this.reviewId, r.revision).subscribe({
      next: updated => {
        this.busy.set(false);
        this.review.set(updated);
        this.notice.set(`Accepted. Your workbook now uses revision ${updated.acceptedRevision}.`);
      },
      error: (e: WorkspaceError) => {
        this.busy.set(false);
        this.actionError.set(e.message);
        // A newer revision replaced this one: show it.
        if (e.errorCode === 'STALE_REVISION') this.load();
      },
    });
  }

  requestCorrection(): void {
    const r = this.review();
    if (!r || !this.message.trim()) return;
    this.busy.set(true);
    this.actionError.set(null);
    this.api.requestCorrection(this.reviewId, r.revision, this.message).subscribe({
      next: updated => {
        this.busy.set(false);
        this.correcting.set(false);
        this.review.set(updated);
        this.notice.set('Your request went to the Class Co-ordinator.');
      },
      error: (e: WorkspaceError) => { this.busy.set(false); this.actionError.set(e.message); },
    });
  }
}
