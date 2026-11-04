import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CREDENTIAL_EMAIL_REASON_LABEL, CREDENTIAL_STATUS_LABEL, CredentialEmail } from '../../../core/models/coordination.model';
import { CoordinationService } from '../../../core/services/coordination.service';
import { WorkspaceError } from '../../../core/services/faculty-workspace.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { roman } from '../setup-steps';
import { saveFile } from './save-file';

/**
 * The log of set-password emails sent to the department's faculty (API_CONTRACT
 * §15.3, CRD-36). It records that a link went out, never a password or the link itself.
 */
@Component({
  selector: 'app-credential-emails',
  standalone: true,
  imports: [DatePipe, IconComponent],
  host: { class: 'block space-y-6' },
  template: `
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="max-w-2xl text-sm text-ink-soft">One row for each email with a set-password link. Passwords are never sent, so none appear here.</p>
      <button type="button" class="btn btn-outline" [disabled]="exporting()" (click)="exportSheet()">
        @if (exporting()) { <span class="spinner"></span> Exporting… } @else { <app-icon name="download" class="h-4 w-4" /> Export to Excel }
      </button>
    </div>

    @if (actionError()) {
      <div class="alert alert-error" role="alert">
        <app-icon name="alert" class="mt-0.5 h-4 w-4" />
        <p class="flex-1">{{ actionError() }}</p>
      </div>
    }

    @if (loading()) {
      <div class="skeleton h-60" aria-busy="true" aria-label="Loading sign-in emails"></div>
    } @else if (error()) { @let e = error()!;
      <div class="alert alert-error" role="alert">
        <app-icon name="alert" class="mt-0.5 h-4 w-4" />
        <div class="flex-1"><p class="font-semibold">Couldn’t load the sign-in emails</p><p class="mt-0.5">{{ e.message }}</p></div>
        <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
      </div>
    } @else if (!rows().length) {
      <div class="card empty-state py-12">
        <app-icon name="users" class="h-6 w-6 text-ink-muted" />
        <p class="empty-title">No sign-in emails yet</p>
        <p class="empty-text">Faculty get their set-password link when a semester’s allocation is completed.</p>
      </div>
    } @else {
      <section class="card overflow-hidden" aria-label="Sign-in emails">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="th">Sent to</th>
                <th class="th">Sent on</th>
                <th class="th">Reason</th>
                <th class="th">Subjects</th>
                <th class="th">Link valid until</th>
                <th class="th">Delivery</th>
                <th class="th">Sign-in now</th>
              </tr>
            </thead>
            <tbody>
              @for (m of rows(); track m.emailId) {
                <tr>
                  <td class="td">
                    <p class="font-medium text-ink">{{ m.to.fullName }}</p>
                    <p class="text-[13px] text-ink-muted">{{ m.to.email }}</p>
                  </td>
                  <td class="td tnum whitespace-nowrap">{{ m.sentAt | date: 'd MMM y, h:mm a' }}</td>
                  <td class="td">
                    <p class="whitespace-nowrap">{{ reasonLabel[m.reason] }}</p>
                    @if (m.semester; as s) { <p class="whitespace-nowrap text-[13px] text-ink-muted">Sem {{ roman(s.semesterNumber) }}, {{ s.academicYearName }}</p> }
                  </td>
                  <td class="td min-w-[220px] text-[13px]">
                    @for (x of m.subjects; track $index) {
                      <p class="leading-relaxed"><span class="tnum">{{ x.courseCode }}</span> {{ x.courseName }}@if (x.division) {<span class="text-ink-muted"> · Div {{ x.division }}</span>}</p>
                    } @empty { <span class="text-ink-muted">—</span> }
                  </td>
                  <td class="td tnum whitespace-nowrap">{{ m.linkExpiresAt | date: 'd MMM y, h:mm a' }}</td>
                  <td class="td whitespace-nowrap">{{ deliveryLabel[m.deliveryStatus] }}</td>
                  <td class="td whitespace-nowrap">{{ statusLabel[m.credentialStatus] }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <div class="border-t border-line px-4 py-3 text-[13px] text-ink-muted">
          {{ rows().length }} {{ rows().length === 1 ? 'email' : 'emails' }}
        </div>
      </section>
    }
  `,
})
export class CredentialEmailsComponent {
  private readonly api = inject(CoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly rows = signal<CredentialEmail[]>([]);
  readonly loading = signal(true);
  readonly error = signal<WorkspaceError | null>(null);
  readonly actionError = signal<string | null>(null);
  readonly exporting = signal(false);

  readonly roman = roman;
  readonly reasonLabel = CREDENTIAL_EMAIL_REASON_LABEL;
  readonly statusLabel = CREDENTIAL_STATUS_LABEL;
  readonly deliveryLabel: Record<CredentialEmail['deliveryStatus'], string> = { QUEUED: 'Queued', SENT: 'Sent', FAILED: 'Failed' };

  constructor() {
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.credentialEmails().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => { this.rows.set(r); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  exportSheet(): void {
    this.exporting.set(true);
    this.actionError.set(null);
    this.api.credentialEmailsExport().subscribe({
      next: f => { this.exporting.set(false); saveFile(f); },
      error: (e: WorkspaceError) => { this.exporting.set(false); this.actionError.set(e.message); },
    });
  }
}
