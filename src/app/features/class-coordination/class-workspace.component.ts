import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MyClass } from '../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../core/services/class-coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { IconComponent } from '../../shared/ui/icon.component';
import { roman } from '../coordination/setup-steps';
import { ClassAcceptanceComponent } from './class-acceptance.component';
import { OpenElectivesComponent } from './open-electives.component';
import { StudentRecordsComponent } from './student-records.component';

/**
 * The Class Co-ordinator's section of the Faculty portal (API_CONTRACT §21). It sits
 * beside their normal subjects; the server limits every call to their assigned class.
 */
@Component({
  selector: 'app-class-workspace',
  standalone: true,
  imports: [FormsModule, IconComponent, StudentRecordsComponent, OpenElectivesComponent, ClassAcceptanceComponent],
  template: `
    <div class="page-wide space-y-6">
      <header class="page-header">
        <div>
          <p class="page-kicker">Class Co-ordinator</p>
          <h1 class="page-title">{{ current()?.className ?? 'Class management' }}</h1>
          <p class="page-subtitle">
            @if (current(); as c) { {{ c.academicYear.name }}, {{ semesters(c) }}. You keep the official student list; faculty teaching the class work from it. }
            @else { The class you co-ordinate. }
          </p>
        </div>
      </header>

      @if (loading()) {
        <div class="skeleton h-80" aria-busy="true" aria-label="Loading your classes"></div>
      } @else if (error()) { @let e = error()!;
        <div class="alert alert-error" role="alert">
          <app-icon name="alert" class="mt-0.5 h-4 w-4" />
          <div class="flex-1"><p class="font-semibold">Couldn’t load your classes</p><p class="mt-0.5">{{ e.message }}</p></div>
          <button type="button" class="btn btn-outline btn-sm" (click)="load()">Try again</button>
        </div>
      } @else if (!classes().length) {
        <div class="card empty-state py-14">
          <app-icon name="users" class="h-6 w-6 text-ink-muted" />
          <p class="empty-title">You aren’t a Class Co-ordinator</p>
          <p class="empty-text">Your departmental Co-ordinator assigns one faculty member to each class every academic year. You’ll get an email if it’s you.</p>
        </div>
      } @else {
        <div class="flex flex-wrap items-center justify-between gap-3">
          <nav class="tabs" aria-label="Class management">
            <button type="button" class="tab" [class.tab-active]="tab() === 'students'" [attr.aria-pressed]="tab() === 'students'" (click)="tab.set('students')">Students</button>
            <button type="button" class="tab" [class.tab-active]="tab() === 'electives'" [attr.aria-pressed]="tab() === 'electives'" (click)="tab.set('electives')">Open electives</button>
            <button type="button" class="tab" [class.tab-active]="tab() === 'acceptance'" [attr.aria-pressed]="tab() === 'acceptance'" (click)="tab.set('acceptance')">Faculty acceptance</button>
          </nav>
          @if (classes().length > 1) {
            <div class="field w-full sm:w-64">
              <label class="sr-only" for="cw-class">Class</label>
              <select id="cw-class" class="field-select h-10" [ngModel]="selectedId()" (ngModelChange)="selectedId.set($event)">
                @for (c of classes(); track c.classRecordId) { <option [value]="c.classRecordId">{{ c.className }}, {{ c.academicYear.name }}</option> }
              </select>
            </div>
          }
        </div>

        <!-- Keyed on the class so its screens reload when it changes -->
        @for (id of [selectedId()]; track id) {
          @switch (tab()) {
            @case ('students') { <app-student-records [classRecordId]="id" /> }
            @case ('electives') { <app-open-electives [classRecordId]="id" /> }
            @case ('acceptance') { <app-class-acceptance [classRecordId]="id" /> }
          }
        }
      }
    </div>
  `,
})
export class ClassWorkspaceComponent {
  private readonly api = inject(ClassCoordinationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly classes = signal<MyClass[]>([]);
  readonly selectedId = signal('');
  readonly tab = signal<'students' | 'electives' | 'acceptance'>('students');
  readonly loading = signal(true);
  readonly error = signal<WorkspaceError | null>(null);
  readonly current = computed(() => this.classes().find(c => c.classRecordId === this.selectedId()) ?? null);

  constructor() { this.load(); }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.myClasses().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: list => {
        this.classes.set(list);
        this.selectedId.set((list.find(c => c.isCurrentYear) ?? list[0])?.classRecordId ?? '');
        this.loading.set(false);
      },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  semesters(c: MyClass): string { return `Semesters ${c.semesterNumbers.map(roman).join(' and ')}`; }
}
