/**
 * ============================================================================
 *  class-coordination.service.ts  —  API_CONTRACT.md §21
 * ============================================================================
 *  Class Co-ordinators, the official student database, Open Electives and the
 *  faculty's review of them. Validation, counts and states come from the
 *  backend; this service only fetches and forwards. With `environment.useMockData`
 *  it talks to the store inside the coordinator's mock backend.
 * ============================================================================
 */
import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { Observable, defer, delay, from, map, of, tap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { ApiResponse, ExportFile, Page } from '../models/common.model';
import {
  ClassAcceptance, ClassAssignment, ClassCode, ClassCoordinatorBoard, CorrectionRequest, ElectiveBoard, ElectiveStudentRow, EligibleFaculty,
  MyClass, RosterStudent, SheetImportPreview, SheetImportResult, StudentDataStatus, StudentDatabase, StudentInput, StudentQuery, StudentRecord,
  StudentRecordReview, StudentRevision, StudentValidationReport,
} from '../models/class-coordination.model';
import { coordinationMock } from '../mocks/mock-backend';
import { MockError } from '../mocks/mock-error';
import { readXlsx } from '../mocks/xlsx-lite';
import { signedInEmail, toWorkspaceError } from './faculty-workspace.service';

const query = (q: object) => new HttpParams({ fromObject: Object.fromEntries(
  Object.entries(q).filter(([, v]) => v !== undefined && v !== ''),
) as Record<string, string | number> });

@Injectable({ providedIn: 'root' })
export class ClassCoordinationService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;
  private readonly useMock = environment.useMockData;
  private readonly mock = this.useMock ? coordinationMock().classes : null;

  /** Whether to show "Class management" in the sidebar. The server still checks every call. */
  readonly isClassCoordinator = signal(false);

  private get me(): string | null { return signedInEmail(); }

  /* ---- §21.1 Class Co-ordinator assignment (departmental Co-ordinator) ---- */

  /** CLS-1 — GET /coordination/class-coordinators */
  board(academicYearId?: string): Observable<ClassCoordinatorBoard> {
    return this.call(() => this.mock!.board(this.me, academicYearId), () => this.get('/coordination/class-coordinators', query({ academicYearId })), 350);
  }

  /** CLS-2 — GET /coordination/class-coordinators/eligible-faculty */
  eligibleFaculty(academicYearId?: string): Observable<EligibleFaculty[]> {
    return this.call(() => this.mock!.eligibleFaculty(this.me, academicYearId), () => this.get('/coordination/class-coordinators/eligible-faculty', query({ academicYearId })), 250);
  }

  /** CLS-3 — POST /coordination/class-coordinators */
  assign(body: { academicYearId: string; classCode: ClassCode; facultyUserId: string }): Observable<ClassAssignment> {
    return this.call(() => this.mock!.assign(this.me, body), () => this.post('/coordination/class-coordinators', body), 500);
  }

  /** CLS-4 — GET /coordination/class-coordinators/history */
  history(q: { academicYearId?: string; classCode?: ClassCode } = {}): Observable<ClassAssignment[]> {
    return this.call(() => this.mock!.history(this.me, q), () => this.get('/coordination/class-coordinators/history', query(q)), 300);
  }

  /** CLS-5 — POST /coordination/class-coordinators/{assignmentId}/resend-email */
  resendAssignmentEmail(assignmentId: string): Observable<ClassAssignment> {
    return this.call(() => this.mock!.resendAssignmentEmail(this.me, assignmentId), () => this.post(`/coordination/class-coordinators/${assignmentId}/resend-email`, {}), 400);
  }

  /** CLS-6 — GET /me/class-coordination */
  myClasses(): Observable<MyClass[]> {
    return this.call(() => this.mock!.myClasses(this.me), () => this.get<MyClass[]>('/me/class-coordination'), 200)
      .pipe(tap(list => this.isClassCoordinator.set(list.length > 0)));
  }

  /* ---- §21.2 Students (Class Co-ordinator) ---- */

  /** STU-1 — GET …/student-database */
  database(id: string): Observable<StudentDatabase> {
    return this.call(() => this.mock!.database(this.me, id), () => this.get(`${this.cls(id)}/student-database`), 250);
  }

  /** STU-2 — GET …/students */
  students(id: string, q: StudentQuery = {}): Observable<Page<StudentRecord>> {
    return this.call(() => this.mock!.students(this.me, id, q), () => this.get(`${this.cls(id)}/students`, query(q)), 300);
  }

  /** STU-3 — POST …/students */
  addStudent(id: string, body: Partial<StudentInput>): Observable<StudentRecord> {
    return this.call(() => this.mock!.addStudent(this.me, id, body), () => this.post(`${this.cls(id)}/students`, body), 400);
  }

  /** STU-4 — PATCH …/students/{studentId} */
  updateStudent(id: string, studentId: string, body: Partial<StudentInput>): Observable<StudentRecord> {
    return this.call(() => this.mock!.updateStudent(this.me, id, studentId, body),
      () => this.http.patch<ApiResponse<StudentRecord>>(`${this.base}${this.cls(id)}/students/${studentId}`, body).pipe(map(r => r.data)), 400);
  }

  /** STU-5 — DELETE …/students/{studentId} */
  deleteStudent(id: string, studentId: string): Observable<void> {
    return this.call(() => this.mock!.deleteStudent(this.me, id, studentId),
      () => this.http.delete<void>(`${this.base}${this.cls(id)}/students/${studentId}`), 350);
  }

  /** STU-6 — GET …/students/import-template */
  studentTemplate(id: string): Observable<ExportFile> {
    return this.call(() => this.mock!.studentTemplate(this.me, id), () => this.get(`${this.cls(id)}/students/import-template`), 250);
  }

  /** STU-7 — POST …/students/import (multipart). Returns a preview; nothing is saved yet. */
  importStudents(id: string, file: File): Observable<SheetImportPreview> {
    return this.upload(file, sheet => this.mock!.importStudents(this.me, id, file.name, sheet), `${this.cls(id)}/students/import`);
  }

  /** STU-8 — POST …/students/import/{importId}/commit */
  commitStudentImport(id: string, importId: string): Observable<SheetImportResult> {
    return this.call(() => this.mock!.commitImport(this.me, id, importId), () => this.post(`${this.cls(id)}/students/import/${importId}/commit`, {}), 500);
  }

  /** STU-9 — GET …/students/export */
  exportStudents(id: string): Observable<ExportFile> {
    return this.call(() => this.mock!.exportStudents(this.me, id), () => this.get(`${this.cls(id)}/students/export`), 300);
  }

  /** STU-10 — GET …/student-database/validation */
  validation(id: string): Observable<StudentValidationReport> {
    return this.call(() => this.mock!.validation(this.me, id), () => this.get(`${this.cls(id)}/student-database/validation`), 300);
  }

  /** STU-11 — POST …/student-database/finalize */
  finalizeStudents(id: string, version: number): Observable<StudentDatabase> {
    return this.call(() => this.mock!.finalizeStudents(this.me, id, { version }), () => this.post(`${this.cls(id)}/student-database/finalize`, { version }), 500);
  }

  /** STU-12 — POST …/student-database/revisions */
  startRevision(id: string, version: number, reason: string): Observable<StudentDatabase> {
    return this.call(() => this.mock!.startRevision(this.me, id, { version, reason }), () => this.post(`${this.cls(id)}/student-database/revisions`, { version, reason }), 400);
  }

  /** STU-13 — GET …/student-database/revisions */
  revisions(id: string): Observable<StudentRevision[]> {
    return this.call(() => this.mock!.revisions(this.me, id), () => this.get(`${this.cls(id)}/student-database/revisions`), 250);
  }

  /** STU-14 — GET …/acceptance */
  acceptance(id: string): Observable<ClassAcceptance> {
    return this.call(() => this.mock!.acceptance(this.me, id), () => this.get(`${this.cls(id)}/acceptance`), 300);
  }

  /** STU-15 — POST …/corrections/{correctionId}/resolve */
  resolveCorrection(id: string, correctionId: string, note: string): Observable<CorrectionRequest> {
    return this.call(() => this.mock!.resolveCorrection(this.me, id, correctionId, { note }), () => this.post(`${this.cls(id)}/corrections/${correctionId}/resolve`, { note }), 400);
  }

  /* ---- §21.3 Open Electives (Class Co-ordinator) ---- */

  /** ELE-1 — GET …/electives */
  electives(id: string): Observable<ElectiveBoard> {
    return this.call(() => this.mock!.electives(this.me, id), () => this.get(`${this.cls(id)}/electives`), 300);
  }

  /** ELE-2 — GET …/electives/slots/{slotKey}/students */
  electiveStudents(id: string, slotKey: string): Observable<ElectiveStudentRow[]> {
    return this.call(() => this.mock!.electiveStudents(this.me, id, slotKey), () => this.get(`${this.cls(id)}/electives/slots/${encodeURIComponent(slotKey)}/students`), 250);
  }

  /** ELE-3 — PUT …/electives/slots/{slotKey}/students/{studentId} */
  setElectiveChoices(id: string, slotKey: string, studentId: string, subjectKeys: string[]): Observable<ElectiveStudentRow> {
    return this.call(() => this.mock!.setElectiveChoices(this.me, id, slotKey, studentId, { subjectKeys }),
      () => this.put(`${this.cls(id)}/electives/slots/${encodeURIComponent(slotKey)}/students/${studentId}`, { subjectKeys }), 150);
  }

  /** ELE-4 — PUT …/electives/slots/{slotKey}/rule */
  setElectiveRule(id: string, slotKey: string, rule: { minChoices: number; maxChoices: number }): Observable<ElectiveBoard> {
    return this.call(() => this.mock!.setElectiveRule(this.me, id, slotKey, rule), () => this.put(`${this.cls(id)}/electives/slots/${encodeURIComponent(slotKey)}/rule`, rule), 300);
  }

  /** ELE-5 — GET …/electives/import-template */
  electiveTemplate(id: string): Observable<ExportFile> {
    return this.call(() => this.mock!.electiveTemplate(this.me, id), () => this.get(`${this.cls(id)}/electives/import-template`), 250);
  }

  /** ELE-6 — POST …/electives/import (multipart). Returns a preview; nothing is saved yet. */
  importElectives(id: string, file: File): Observable<SheetImportPreview> {
    return this.upload(file, sheet => this.mock!.importElectives(this.me, id, file.name, sheet), `${this.cls(id)}/electives/import`);
  }

  /** ELE-8 — POST …/electives/import/{importId}/commit */
  commitElectiveImport(id: string, importId: string): Observable<SheetImportResult> {
    return this.call(() => this.mock!.commitImport(this.me, id, importId), () => this.post(`${this.cls(id)}/electives/import/${importId}/commit`, {}), 500);
  }

  /** ELE-7 — GET …/electives/export */
  exportElectives(id: string, subjectKey?: string): Observable<ExportFile> {
    return this.call(() => this.mock!.exportElectives(this.me, id, subjectKey), () => this.get(`${this.cls(id)}/electives/export`, query({ subjectKey })), 300);
  }

  /** ELE-9 — POST …/electives/finalize */
  finalizeElectives(id: string, version: number): Observable<ElectiveBoard> {
    return this.call(() => this.mock!.finalizeElectives(this.me, id, { version }), () => this.post(`${this.cls(id)}/electives/finalize`, { version }), 500);
  }

  /** ELE-10 — POST …/electives/revisions */
  reviseElectives(id: string, version: number): Observable<ElectiveBoard> {
    return this.call(() => this.mock!.reviseElectives(this.me, id, { version }), () => this.post(`${this.cls(id)}/electives/revisions`, { version }), 400);
  }

  /* ---- §21.4 Faculty review ---- */

  /** SRF-1 — GET /me/student-records */
  myReviews(): Observable<StudentRecordReview[]> {
    return this.call(() => this.mock!.myReviews(this.me), () => this.get('/me/student-records'), 250);
  }

  /** SRF-2 — GET /me/student-records/{reviewId} */
  myReview(reviewId: string): Observable<StudentRecordReview> {
    return this.call(() => this.mock!.myReview(this.me, reviewId), () => this.get(`/me/student-records/${reviewId}`), 250);
  }

  /** SRF-3 — GET /me/student-records/{reviewId}/students */
  reviewStudents(reviewId: string, q: { search?: string; page?: number; size?: number } = {}): Observable<Page<RosterStudent>> {
    return this.call(() => this.mock!.reviewStudents(this.me, reviewId, q), () => this.get(`/me/student-records/${reviewId}/students`, query(q)), 300);
  }

  /** SRF-4 — POST /me/student-records/{reviewId}/accept */
  acceptReview(reviewId: string, revision: number): Observable<StudentRecordReview> {
    return this.call(() => this.mock!.acceptReview(this.me, reviewId, { revision }), () => this.post(`/me/student-records/${reviewId}/accept`, { revision }), 450);
  }

  /** SRF-5 — POST /me/student-records/{reviewId}/corrections */
  requestCorrection(reviewId: string, revision: number, message: string): Observable<StudentRecordReview> {
    return this.call(() => this.mock!.requestCorrection(this.me, reviewId, { revision, message }), () => this.post(`/me/student-records/${reviewId}/corrections`, { revision, message }), 450);
  }

  /**
   * WB-3 — GET /offerings/{offeringId}/student-data. Null when the course has no class record yet.
   * Only the mock uses `courseCode`: it doesn't know the ids of courses the live backend serves.
   */
  studentData(offeringId: string, courseCode?: string): Observable<StudentDataStatus | null> {
    return this.call(() => this.mock!.studentData(this.me, offeringId, courseCode), () => this.get(`/offerings/${offeringId}/student-data`), 200);
  }

  /* ---- plumbing ---- */

  private cls(id: string): string { return `/class-coordination/classes/${id}`; }

  private upload(file: File, preview: (sheet: string[][]) => SheetImportPreview, path: string): Observable<SheetImportPreview> {
    const source$ = this.useMock
      ? defer(() => from((async () => {
          coordinationMock().checkUpload(file.name, file.size);
          let sheet: string[][];
          try { sheet = await readXlsx(await file.arrayBuffer()); }
          catch { throw new MockError(422, 'BAD_TEMPLATE', 'This file couldn’t be read as an Excel workbook. Save it as .xlsx and try again.'); }
          return preview(sheet);
        })())).pipe(delay(600))
      : (() => {
          const form = new FormData();
          form.append('meta', new Blob(['{}'], { type: 'application/json' }));
          form.append('file', file, file.name);
          return this.post<SheetImportPreview>(path, form);
        })();
    return this.normalise(source$);
  }

  private get<T>(path: string, params?: HttpParams): Observable<T> {
    return this.http.get<ApiResponse<T>>(`${this.base}${path}`, { params }).pipe(map(r => r.data));
  }

  private post<T>(path: string, body: unknown): Observable<T> {
    return this.http.post<ApiResponse<T>>(`${this.base}${path}`, body).pipe(map(r => r.data));
  }

  private put<T>(path: string, body: unknown): Observable<T> {
    return this.http.put<ApiResponse<T>>(`${this.base}${path}`, body).pipe(map(r => r.data));
  }

  private call<T>(mockFn: () => T, httpFn: () => Observable<T>, latency = 300): Observable<T> {
    const source$ = this.useMock
      ? defer(() => {
          try { return of(mockFn()).pipe(delay(latency)); }
          catch (e) { return throwError(() => e); }
        })
      : httpFn();
    return this.normalise(source$);
  }

  private normalise<T>(source$: Observable<T>): Observable<T> {
    return new Observable<T>(sub => source$.subscribe({
      next: v => sub.next(v),
      complete: () => sub.complete(),
      error: e => sub.error(toWorkspaceError(e)),
    }));
  }
}
