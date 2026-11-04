import { NgClass } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AcademicYearOption, CoordinatorOverview, SemesterSetupRecord, SemesterSetupSummary, SemesterType } from '../../core/models/coordination.model';
import { CoordinationService } from '../../core/services/coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../shared/ui/body-portal.directive';
import { IconComponent } from '../../shared/ui/icon.component';
import { SEMESTER_TYPES, roman, semesterOptions, semesterTypeOf, termOf, yearOfStudy } from './setup-steps';

/**
 * Coordinator dashboard (API_CONTRACT §15.1). The planner goes from semester type
 * to academic year to semester: a semester with a saved setup opens it (CRD-12 says
 * which), one without starts the creation dialog (CRD-13), so nothing is overwritten.
 * Below it: the year's totals and the setups of other years (CRD-34).
 * Every count and status comes from the backend.
 */
@Component({
  selector: 'app-coordination-dashboard',
  standalone: true,
  imports: [NgClass, FormsModule, RouterLink, IconComponent, BodyPortalDirective],
  templateUrl: './coordination-dashboard.component.html',
})
export class CoordinationDashboardComponent {
  private readonly api = inject(CoordinationService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  readonly years = signal<AcademicYearOption[]>([]);
  readonly yearId = signal<string | null>(null);
  readonly data = signal<CoordinatorOverview | null>(null);
  readonly loading = signal(true);
  readonly error = signal<WorkspaceError | null>(null);

  /* ---- planner: semester type → academic year → semester ---- */
  readonly semesterTypes = SEMESTER_TYPES;
  readonly semesterType = signal<SemesterType | null>(null);
  readonly selectedSemester = signal<number | null>(null);
  readonly options = computed(() => {
    const type = this.semesterType();
    return type ? semesterOptions(type) : [];
  });
  readonly selectedOption = computed(() => this.options().find(o => o.semesterNumber === this.selectedSemester()) ?? null);
  readonly selectedTypeInfo = computed(() => this.semesterTypes.find(t => t.type === this.semesterType()) ?? null);
  readonly selectedYearName = computed(() => this.years().find(y => y.academicYearId === this.yearId())?.name ?? '');
  /** The overview, once it's the one for the chosen year. */
  readonly currentOverview = computed(() => {
    const d = this.data();
    return d?.academicYear.academicYearId === this.yearId() ? d : null;
  });

  /* ---- saved setups of other academic years (CRD-34) ---- */
  readonly records = signal<SemesterSetupRecord[]>([]);
  readonly recordsError = signal<string | null>(null);
  readonly otherYearRecords = computed(() => this.records().filter(r => r.academicYear.academicYearId !== this.yearId()));

  /* ---- create dialog ---- */
  readonly creating = signal(false);
  readonly saving = signal(false);
  readonly createError = signal<string | null>(null);
  newSemester: number | null = null;
  hasDivisions = false;
  divisionsText = 'A, B';

  roman = roman;
  yearOfStudy = yearOfStudy;
  termOf = termOf;

  /** Year-wide sums of the backend's per-semester counts. */
  readonly totals = computed(() => {
    const setups = (this.data()?.semesters ?? []).map(s => s.setup).filter((s): s is SemesterSetupSummary => !!s);
    return {
      started: setups.length,
      completed: setups.filter(s => s.status === 'COMPLETED').length,
      configured: setups.reduce((n, s) => n + s.subjects.configured, 0),
      assigned: setups.reduce((n, s) => n + s.subjects.assigned, 0),
      accepted: setups.reduce((n, s) => n + s.subjects.accepted, 0),
    };
  });

  constructor() {
    const query = this.route.snapshot.queryParamMap;
    const term = query.get('term');
    if (term === 'ODD' || term === 'EVEN') {
      this.semesterType.set(term);
      const semester = Number(query.get('semester'));
      if (semesterOptions(term).some(o => o.semesterNumber === semester)) this.selectedSemester.set(semester);
    }
    this.api.academicYears().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ys => {
        this.years.set(ys);
        const wanted = query.get('year');
        this.yearId.set(ys.find(y => y.academicYearId === wanted)?.academicYearId ?? ys.find(y => y.isCurrent)?.academicYearId ?? ys[0]?.academicYearId ?? null);
        if (this.yearId()) {
          this.load();
          this.loadRecords();
        } else {
          this.loading.set(false);
        }
      },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  load(): void {
    this.loading.set(true);
    this.error.set(null);
    this.api.overview(this.yearId() ?? undefined).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: d => { this.data.set(d); this.loading.set(false); },
      error: (e: WorkspaceError) => { this.error.set(e); this.loading.set(false); },
    });
  }

  loadRecords(): void {
    this.recordsError.set(null);
    this.api.setups().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => this.records.set(r),
      error: (e: WorkspaceError) => this.recordsError.set(e.message),
    });
  }

  changeYear(id: string): void {
    this.yearId.set(id);
    this.syncUrl();
    this.load();
  }

  chooseType(type: SemesterType): void {
    if (type === this.semesterType()) return;
    this.semesterType.set(type);
    this.selectedSemester.set(null);
    this.syncUrl();
  }

  chooseSemester(semesterNumber: number): void {
    this.selectedSemester.set(semesterNumber);
    this.syncUrl();
  }

  /** The saved setup of a semester in the chosen year, if the backend has one. */
  setupOf(semesterNumber: number): SemesterSetupSummary | null {
    return this.currentOverview()?.semesters.find(s => s.semesterNumber === semesterNumber)?.setup ?? null;
  }

  /** Keeps the planner's choices in the URL, so coming back from a setup restores them. */
  private syncUrl(): void {
    this.router.navigate([], {
      relativeTo: this.route, replaceUrl: true,
      queryParams: { year: this.yearId(), term: this.semesterType(), semester: this.selectedSemester() },
    });
  }

  /* ---- create a semester setup (CRD-13) ---- */

  openCreate(semesterNumber: number): void {
    this.newSemester = semesterNumber;
    this.hasDivisions = false;
    this.divisionsText = 'A, B';
    this.createError.set(null);
    this.creating.set(true);
  }

  closeCreate(): void {
    if (!this.saving()) this.creating.set(false);
  }

  create(): void {
    const yearId = this.yearId();
    if (!yearId || this.newSemester == null) return;
    this.saving.set(true);
    this.createError.set(null);
    this.api.createSetup({
      academicYearId: yearId,
      semesterNumber: this.newSemester,
      semesterType: semesterTypeOf(this.newSemester),
      divisions: this.hasDivisions ? this.divisionsText.split(',') : [],
    }).subscribe({
      next: s => {
        this.saving.set(false);
        this.creating.set(false);
        this.router.navigate([s.setupId], { relativeTo: this.route });
      },
      error: (e: WorkspaceError) => {
        this.saving.set(false);
        this.createError.set(e.message);
        // Someone else created it first: refresh, so the planner offers to open that record.
        if (e.errorCode === 'SETUP_EXISTS') { this.load(); this.loadRecords(); }
      },
    });
  }
}
