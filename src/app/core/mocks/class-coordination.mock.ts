/**
 * In-memory stand-in for API_CONTRACT §21. It applies the rules the backend must:
 * one active Class Co-ordinator per class and year with history kept, students
 * validated and finalized as numbered revisions, Open Electives on top of the
 * official list, and each faculty member seeing only the list for what they teach.
 */
import { ExportFile, Page } from '../models/common.model';
import {
  AcademicYearRef, ClassAcceptance, ClassAcceptanceRow, ClassAssignment, ClassCode, ClassCoordinatorBoard, CorrectionRequest,
  ElectiveBoard, ElectiveIssue, ElectiveSlot, ElectiveStudentRow, EligibleFaculty, MyClass, ReviewStatus, RosterStudent,
  STUDENT_COLUMNS, SheetImportPreview, SheetImportResult, StudentDataStatus, StudentDatabase, StudentField, StudentInput, StudentIssue,
  StudentIssueCode, StudentQuery, StudentRecord, StudentRecordReview, StudentRevision, StudentValidationReport,
} from '../models/class-coordination.model';
import { AcademicYearOption, FacultyMember } from '../models/coordination.model';
import { MockError } from './mock-error';

export const CLASS_SEMESTERS: Record<ClassCode, number[]> = { SY: [3, 4], TY: [5, 6], BE: [7, 8] };
const CLASS_CODES: ClassCode[] = ['SY', 'TY', 'BE'];
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
const MAX_IMPORT_ROWS = 1000;
const now = () => new Date().toISOString();

/** One subject someone teaches. `subjectKey` is set for an elective option. */
export interface TeachingRecord {
  academicYearId: string;
  semesterNumber: number;
  email: string;
  fullName: string;
  courseCode: string;
  courseName: string;
  subjectKey?: string;
  offeringId?: string;
}

export interface ElectiveSlotSource {
  slotKey: string;
  slotName: string;
  semesterNumber: number;
  groupCode: string;
  syllabusDeclared: boolean;
  options: { subjectKey: string; course: { courseCode: string; courseName: string } }[];
}

/** What this store reads from the coordinator's side. */
export interface ClassHooks {
  department: { departmentId: string; departmentName: string; shortName: string };
  coordinator: { fullName: string; email: string };
  faculty(): FacultyMember[];
  years(): AcademicYearOption[];
  teaching(academicYearId: string, semesters: number[]): TeachingRecord[];
  electiveSlots(academicYearId: string, semesters: number[]): ElectiveSlotSource[];
  checkUpload(fileName: string, sizeBytes: number): void;
  sheetFile(fileId: string, fileName: string, sheetName: string, rows: string[][], widths: number[]): ExportFile;
}

type StoredStudent = StudentInput & { studentId: string };

interface Snapshot<T> {
  revision: number;
  data: T;
  finalizedAt: string;
  finalizedBy: string;
}

interface ClassData {
  classRecordId: string;
  classCode: ClassCode;
  academicYearId: string;
  status: 'DRAFT' | 'FINALIZED';
  revision: number;
  version: number;
  students: StoredStudent[];
  revisions: (Snapshot<StoredStudent[]> & { reason?: string; changes: StudentRevision['changes'] })[];
  pendingReason?: string;
  electives: {
    status: 'DRAFT' | 'FINALIZED';
    revision: number;
    version: number;
    rules: Record<string, { minChoices: number; maxChoices: number }>;
    /** slotKey → studentId → the options chosen. */
    picks: Record<string, Record<string, string[]>>;
    revisions: Snapshot<{ picks: ElectiveData; studentRevision: number }>[];
  };
  /** `${kind}|${subjectKey}|${email}` → the revision accepted. */
  accepted: Record<string, { revision: number; at: string }>;
  corrections: (CorrectionRequest & { key: string })[];
}

type ElectiveData = Record<string, Record<string, string[]>>;

interface StoredImport {
  classRecordId: string;
  kind: 'STUDENTS' | 'ELECTIVES';
  preview: SheetImportPreview;
  apply: () => void;
  expiresAt: number;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalisePhone = (raw: string): string | null => {
  let d = (raw ?? '').replace(/[\s\-().]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
};

const REQUIRED: StudentField[] = ['firstName', 'lastName', 'rollNumber', 'prn', 'email', 'phone'];
const INFORMATION: StudentField[] = ['motherName', 'fatherName', 'motherPhone', 'fatherPhone', 'permanentAddress', 'homeTown'];
const LABEL = Object.fromEntries(STUDENT_COLUMNS.map(c => [c.field, c.label])) as Record<StudentField, string>;
const sameKey = (v: string) => (v ?? '').trim().toLowerCase();

/** Every check on one student, against the rest of the class. Shared by the list, the import and finalize. */
export function studentIssues(s: StudentInput, others: StudentInput[]): StudentIssue[] {
  const issues: StudentIssue[] = [];
  const add = (field: StudentField, code: StudentIssueCode, severity: StudentIssue['severity'], message: string) =>
    issues.push({ field, code, severity, message });
  for (const f of REQUIRED) {
    if (!(s[f] ?? '').trim()) add(f, 'MISSING_REQUIRED', 'ERROR', `${LABEL[f]} is required.`);
  }
  for (const f of INFORMATION) {
    if (!(s[f] ?? '').trim()) add(f, 'MISSING_INFORMATION', 'WARNING', `${LABEL[f]} is missing.`);
  }
  if ((s.email ?? '').trim() && !EMAIL.test(s.email.trim())) add('email', 'INVALID_EMAIL', 'ERROR', 'Enter a valid email address.');
  for (const f of ['phone', 'motherPhone', 'fatherPhone'] as const) {
    if ((s[f] ?? '').trim() && !normalisePhone(s[f])) add(f, 'INVALID_PHONE', 'ERROR', `${LABEL[f]}: enter a 10-digit mobile number.`);
  }
  if (sameKey(s.rollNumber) && others.some(o => sameKey(o.rollNumber) === sameKey(s.rollNumber))) {
    add('rollNumber', 'DUPLICATE_ROLL_NUMBER', 'ERROR', `Roll number ${s.rollNumber} is used by more than one student.`);
  }
  if (sameKey(s.prn) && others.some(o => sameKey(o.prn) === sameKey(s.prn))) {
    add('prn', 'DUPLICATE_PRN', 'ERROR', `PRN ${s.prn} is used by more than one student.`);
  }
  return issues;
}

const fullName = (s: { firstName: string; lastName: string }) => `${s.firstName} ${s.lastName}`.trim();
const byRoll = (a: { rollNumber: string }, b: { rollNumber: string }) => a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true });

function cleanStudent(body: Partial<StudentInput>, base: StudentInput = emptyStudent()): StudentInput {
  const out = { ...base };
  for (const { field } of STUDENT_COLUMNS) {
    if (body[field] !== undefined) out[field] = String(body[field] ?? '').trim();
  }
  for (const f of ['phone', 'motherPhone', 'fatherPhone'] as const) out[f] = normalisePhone(out[f]) ?? out[f];
  return out;
}

function emptyStudent(): StudentInput {
  return {
    firstName: '', lastName: '', rollNumber: '', email: '', phone: '', motherName: '', fatherName: '',
    motherPhone: '', fatherPhone: '', prn: '', permanentAddress: '', homeTown: '',
  };
}

export class ClassCoordinationMockStore {
  private readonly assignments: ClassAssignment[] = [];
  private readonly classes = new Map<string, ClassData>();
  private readonly imports = new Map<string, StoredImport>();
  private readonly reviewIds = new Map<string, string>();
  /** Emails about finalized lists; the real server hands these to its mail queue. */
  readonly sentEmails: { to: string; subjectLine: string; body: string; at: string }[] = [];
  private seq = 0;

  constructor(private readonly hooks: ClassHooks) {}

  /* ------------------------------ Class Co-ordinator assignment ------------------------------ */

  /** CLS-1 */
  board(me: string | null, academicYearId?: string): ClassCoordinatorBoard {
    this.requireCoordinator(me);
    const year = this.year(academicYearId);
    return {
      department: { departmentId: this.hooks.department.departmentId, departmentName: this.hooks.department.departmentName },
      academicYear: { academicYearId: year.academicYearId, name: year.name },
      classes: CLASS_CODES.map(classCode => {
        const current = this.active(classCode, year.academicYearId);
        return {
          classCode, className: this.className(classCode), semesterNumbers: [...CLASS_SEMESTERS[classCode]],
          ...(current ? { current: structuredClone(current) } : {}),
        };
      }),
    };
  }

  /** CLS-2 */
  eligibleFaculty(me: string | null, academicYearId?: string): EligibleFaculty[] {
    this.requireCoordinator(me);
    const year = this.year(academicYearId);
    return this.hooks.faculty()
      .filter(f => f.status === 'ACTIVE' && f.email !== me)
      .sort((a, b) => a.fullName.localeCompare(b.fullName))
      .map(f => ({
        userId: f.userId, fullName: f.fullName, email: f.email,
        coordinatedClasses: this.assignments
          .filter(a => a.status === 'ACTIVE' && a.academicYear.academicYearId === year.academicYearId && a.faculty.userId === f.userId)
          .map(a => a.className),
      }));
  }

  /** CLS-3: assigns, or changes the current assignment. The earlier record stays as history. */
  assign(me: string | null, body: { academicYearId: string; classCode: ClassCode; facultyUserId: string }, at = now()): ClassAssignment {
    this.requireCoordinator(me);
    if (!CLASS_CODES.includes(body.classCode)) throw new MockError(400, 'VALIDATION_FAILED', 'The class must be SY, TY or BE.');
    const year = this.year(body.academicYearId);
    const f = this.hooks.faculty().find(x => x.userId === body.facultyUserId);
    if (!f) throw new MockError(404, 'NOT_FOUND', 'That faculty member isn’t in your department.');
    if (f.status !== 'ACTIVE') throw new MockError(422, 'PRECONDITION_FAILED', `${f.fullName} is inactive.`);
    if (f.email === me) throw new MockError(422, 'SELF_ASSIGNMENT', 'You can’t assign yourself as a Class Co-ordinator. Another coordinator has to do it.');
    const current = this.active(body.classCode, year.academicYearId);
    if (current?.faculty.userId === f.userId) {
      throw new MockError(409, 'ALREADY_ASSIGNED', `${f.fullName} is already the Class Co-ordinator of ${current.className}. No email was sent.`);
    }
    if (current) {
      current.status = 'REPLACED';
      current.replacedAt = at;
    }
    const className = this.className(body.classCode);
    const semesterNumbers = [...CLASS_SEMESTERS[body.classCode]];
    const assignment: ClassAssignment = {
      assignmentId: `cc-${++this.seq}`, classCode: body.classCode, className,
      academicYear: { academicYearId: year.academicYearId, name: year.name }, semesterNumbers,
      faculty: { userId: f.userId, fullName: f.fullName, email: f.email }, status: 'ACTIVE', isCurrentYear: year.isCurrent,
      assignedBy: this.hooks.coordinator.fullName, assignedAt: at,
      email: this.assignmentEmail(f.fullName, className, year.name, semesterNumbers, at),
    };
    this.assignments.push(assignment);
    this.record(body.classCode, year.academicYearId);
    if (current) {
      this.sentEmails.push({
        to: current.faculty.email, at,
        subjectLine: `Class Co-ordinator change – ${className} – Academic Year ${year.name}`,
        body: `Dear ${current.faculty.fullName},\n\n${f.fullName} is now the Class Co-ordinator for ${className}, academic year ${year.name}. The class’s student records stay with the class.\n\nRegards,\nDepartmental Co-ordinator`,
      });
    }
    return structuredClone(assignment);
  }

  /** CLS-4 */
  history(me: string | null, q: { academicYearId?: string; classCode?: ClassCode } = {}): ClassAssignment[] {
    this.requireCoordinator(me);
    return structuredClone(this.assignments
      .filter(a => (!q.academicYearId || a.academicYear.academicYearId === q.academicYearId) && (!q.classCode || a.classCode === q.classCode))
      .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt)));
  }

  /** CLS-5 */
  resendAssignmentEmail(me: string | null, assignmentId: string): ClassAssignment {
    this.requireCoordinator(me);
    const a = this.assignments.find(x => x.assignmentId === assignmentId);
    if (!a) throw new MockError(404, 'NOT_FOUND', 'That assignment doesn’t exist.');
    if (a.status !== 'ACTIVE') throw new MockError(409, 'INVALID_STATE', 'Only the current Class Co-ordinator can be emailed again.');
    a.email = this.assignmentEmail(a.faculty.fullName, a.className, a.academicYear.name, a.semesterNumbers, now());
    return structuredClone(a);
  }

  /** For the faculty sheet (CRD-1, CRD-35). */
  assignmentsOf(userId: string): ClassAssignment[] {
    return structuredClone(this.assignments.filter(a => a.faculty.userId === userId));
  }

  /** CLS-6 */
  myClasses(me: string | null): MyClass[] {
    return this.assignments
      .filter(a => a.status === 'ACTIVE' && a.faculty.email === me)
      .map(a => ({
        classRecordId: this.record(a.classCode, a.academicYear.academicYearId).classRecordId, classCode: a.classCode, className: a.className,
        academicYear: { ...a.academicYear }, semesterNumbers: [...a.semesterNumbers], isCurrentYear: a.isCurrentYear,
      }))
      .sort((a, b) => b.academicYear.name.localeCompare(a.academicYear.name));
  }

  /* ------------------------------ Students (Class Co-ordinator) ------------------------------ */

  /** STU-1 */
  database(me: string | null, id: string): StudentDatabase {
    const c = this.owned(me, id);
    const issues = this.allIssues(c);
    const official = this.official(c);
    const year = this.yearRef(c);
    const rows = this.acceptanceRows(c).filter(r => r.kind === 'CLASS');
    return {
      classRecordId: id, className: this.className(c.classCode), academicYear: year, semesterNumbers: [...CLASS_SEMESTERS[c.classCode]],
      status: c.status, revision: c.revision, version: c.version, strength: c.students.length,
      ...(official ? { officialRevision: official.revision, finalizedAt: official.finalizedAt, finalizedBy: official.finalizedBy } : {}),
      summary: {
        errors: issues.filter(i => i.severity === 'ERROR').length, warnings: issues.filter(i => i.severity === 'WARNING').length,
        studentsNeedingCorrection: new Set(issues.filter(i => i.severity === 'ERROR').map(i => i.studentId)).size,
        canFinalize: c.status === 'DRAFT' && !!c.students.length && !issues.some(i => i.severity === 'ERROR'),
      },
      openCorrections: c.corrections.filter(x => x.status === 'OPEN').length,
      acceptance: {
        total: rows.length, accepted: rows.filter(r => r.status === 'ACCEPTED').length,
        pending: rows.filter(r => r.status !== 'ACCEPTED').length,
      },
    };
  }

  /** STU-2 */
  students(me: string | null, id: string, q: StudentQuery = {}): Page<StudentRecord> {
    const c = this.owned(me, id);
    const term = sameKey(q.search ?? '');
    const all = c.students
      .map(s => this.studentRecord(s, c))
      .filter(s => !term || sameKey(s.fullName).includes(term) || sameKey(s.rollNumber).includes(term) || sameKey(s.prn).includes(term))
      .filter(s => q.filter !== 'NEEDS_CORRECTION' || s.issues.some(i => i.severity === 'ERROR'))
      .sort(byRoll);
    const size = Math.max(1, q.size ?? 25);
    const page = Math.max(0, q.page ?? 0);
    return { content: all.slice(page * size, page * size + size), page, size, totalElements: all.length, totalPages: Math.max(1, Math.ceil(all.length / size)) };
  }

  /** STU-3: a draft may be incomplete, so problems are reported on the record, not refused. */
  addStudent(me: string | null, id: string, body: Partial<StudentInput>): StudentRecord {
    const c = this.editable(me, id);
    const s: StoredStudent = { ...cleanStudent(body), studentId: `stu-${++this.seq}` };
    if (!s.firstName && !s.rollNumber && !s.prn) throw new MockError(400, 'VALIDATION_FAILED', 'Enter at least the student’s name and roll number.');
    c.students.push(s);
    c.version++;
    return this.studentRecord(s, c);
  }

  /** STU-4 */
  updateStudent(me: string | null, id: string, studentId: string, body: Partial<StudentInput>): StudentRecord {
    const c = this.editable(me, id);
    const i = c.students.findIndex(s => s.studentId === studentId);
    if (i < 0) throw new MockError(404, 'NOT_FOUND', 'That student isn’t in this class.');
    c.students[i] = { ...cleanStudent(body, c.students[i]), studentId };
    c.version++;
    return this.studentRecord(c.students[i], c);
  }

  /** STU-5 */
  deleteStudent(me: string | null, id: string, studentId: string): void {
    const c = this.editable(me, id);
    const i = c.students.findIndex(s => s.studentId === studentId);
    if (i < 0) throw new MockError(404, 'NOT_FOUND', 'That student isn’t in this class.');
    c.students.splice(i, 1);
    c.version++;
  }

  /** STU-6 */
  studentTemplate(me: string | null, id: string): ExportFile {
    const c = this.owned(me, id);
    return this.hooks.sheetFile(`file-students-template-${id}`, `Students_template_${c.classCode}.xlsx`, 'Students', [STUDENT_COLUMNS.map(x => x.label)], STUDENT_COLUMNS.map(() => 20));
  }

  /** STU-7: maps the columns by name, in any order, and checks every row. Saves nothing. */
  importStudents(me: string | null, id: string, fileName: string, sheet: string[][]): SheetImportPreview {
    const c = this.editable(me, id);
    const columns = STUDENT_COLUMNS.map(x => x.label);
    const [header = [], ...body] = sheet;
    const index = this.mapHeader(header, STUDENT_COLUMNS.map(x => ({ key: x.field, label: x.label, aliases: STUDENT_ALIASES[x.field] ?? [] })));
    const missing = STUDENT_COLUMNS.filter(x => index[x.field] === undefined).map(x => x.label);
    const fileErrors = missing.length ? [`These columns are missing: ${missing.join(', ')}.`] : [];
    const rows: SheetImportPreview['rows'] = [];
    const parsed: { rowNumber: number; s: StudentInput }[] = [];
    if (!fileErrors.length) {
      const dataRows = body.map((cells, i) => ({ cells, rowNumber: i + 2 })).filter(r => r.cells.some(x => (x ?? '').trim()));
      if (dataRows.length > MAX_IMPORT_ROWS) fileErrors.push(`The file has more than ${MAX_IMPORT_ROWS} students.`);
      else for (const { cells, rowNumber } of dataRows) {
        const s = cleanStudent(Object.fromEntries(STUDENT_COLUMNS.map(x => [x.field, cells[index[x.field]!] ?? ''])));
        parsed.push({ rowNumber, s });
      }
    }
    if (!fileErrors.length && !parsed.length) fileErrors.push('The file has no student rows.');
    for (const { rowNumber, s } of parsed) {
      const exists = c.students.some(o => (sameKey(s.rollNumber) && sameKey(o.rollNumber) === sameKey(s.rollNumber)) || (sameKey(s.prn) && sameKey(o.prn) === sameKey(s.prn)));
      const repeated = parsed.some(o => o.rowNumber !== rowNumber && o.rowNumber < rowNumber
        && ((sameKey(s.rollNumber) && sameKey(o.s.rollNumber) === sameKey(s.rollNumber)) || (sameKey(s.prn) && sameKey(o.s.prn) === sameKey(s.prn))));
      const issues = studentIssues(s, []);
      const errors = issues.filter(i => i.severity === 'ERROR').map(i => i.message);
      const status = errors.length ? 'INVALID' : exists ? 'ALREADY_EXISTS' : repeated ? 'DUPLICATE_IN_FILE' : 'VALID';
      if (exists) errors.push('A student with this roll number or PRN is already in the class.');
      if (repeated) errors.push('This roll number or PRN appears earlier in the file.');
      rows.push({ rowNumber, cells: STUDENT_COLUMNS.map(x => s[x.field]), status, errors, warnings: issues.filter(i => i.severity === 'WARNING').map(i => i.message) });
    }
    const preview = this.preview(fileName, columns, fileErrors, rows);
    const ready = new Set(rows.filter(r => r.status === 'VALID').map(r => r.rowNumber));
    this.imports.set(preview.importId, {
      classRecordId: id, kind: 'STUDENTS', preview, expiresAt: Date.now() + 30 * 60_000,
      apply: () => {
        for (const p of parsed.filter(x => ready.has(x.rowNumber))) c.students.push({ ...p.s, studentId: `stu-${++this.seq}` });
        c.version++;
      },
    });
    return structuredClone(preview);
  }

  /** STU-8 and ELE-8 */
  commitImport(me: string | null, id: string, importId: string): SheetImportResult {
    const c = this.owned(me, id);
    const stored = this.imports.get(importId);
    if (!stored || stored.classRecordId !== id) throw new MockError(404, 'NOT_FOUND', 'This import isn’t available. Upload the file again.');
    if (stored.expiresAt < Date.now()) {
      this.imports.delete(importId);
      throw new MockError(409, 'IMPORT_EXPIRED', 'This preview has expired. Upload the file again.');
    }
    const { preview } = stored;
    if (preview.fileErrors.length || !preview.counts.valid) throw new MockError(422, 'PRECONDITION_FAILED', 'Nothing in this file can be imported.');
    if (stored.kind === 'STUDENTS' && c.status !== 'DRAFT') throw this.lockedStudents();
    if (stored.kind === 'ELECTIVES' && c.electives.status !== 'DRAFT') throw this.lockedElectives();
    stored.apply();
    this.imports.delete(importId);
    return { imported: preview.counts.valid, skipped: preview.rows.length - preview.counts.valid };
  }

  /** STU-9 */
  exportStudents(me: string | null, id: string): ExportFile {
    const c = this.owned(me, id);
    const year = this.yearRef(c);
    return this.hooks.sheetFile(`file-students-${id}`, `Students_${c.classCode}_${year.name}.xlsx`, 'Students',
      [STUDENT_COLUMNS.map(x => x.label), ...[...c.students].sort(byRoll).map(s => STUDENT_COLUMNS.map(x => s[x.field]))],
      [16, 16, 14, 30, 15, 22, 22, 18, 18, 18, 40, 16]);
  }

  /** STU-10 */
  validation(me: string | null, id: string): StudentValidationReport {
    const c = this.owned(me, id);
    const issues = this.allIssues(c);
    const counts = Object.fromEntries(
      (['MISSING_REQUIRED', 'DUPLICATE_ROLL_NUMBER', 'DUPLICATE_PRN', 'INVALID_EMAIL', 'INVALID_PHONE', 'MISSING_INFORMATION'] as StudentIssueCode[])
        .map(code => [code, issues.filter(i => i.code === code).length])) as Record<StudentIssueCode, number>;
    const blockers = c.students.length ? [] : ['There are no students in the list yet.'];
    return { canFinalize: !blockers.length && !issues.some(i => i.severity === 'ERROR'), strength: c.students.length, blockers, counts, issues };
  }

  /** STU-11 */
  finalizeStudents(me: string | null, id: string, body: { version: number }, by?: string, at = now()): StudentDatabase {
    const c = this.owned(me, id);
    if (c.status !== 'DRAFT') throw new MockError(409, 'ALREADY_FINALIZED', 'These student records are already finalized.');
    this.checkVersion(body.version, c.version);
    const report = this.validation(me, id);
    if (!report.canFinalize) {
      throw new MockError(409, 'STUDENT_RECORDS_INVALID', report.blockers[0]
        ?? `${report.issues.filter(i => i.severity === 'ERROR').length} problems must be corrected before finalizing.`);
    }
    const previous = c.revisions[c.revisions.length - 1];
    const before = new Map((previous?.data ?? []).map(s => [s.studentId, JSON.stringify(s)]));
    const edited = c.students.filter(s => before.has(s.studentId) && before.get(s.studentId) !== JSON.stringify(s)).length;
    const added = c.students.filter(s => !before.has(s.studentId)).length;
    const removed = [...before.keys()].filter(k => !c.students.some(s => s.studentId === k)).length;
    c.revisions.push({
      revision: c.revision, data: structuredClone(c.students), finalizedAt: at,
      finalizedBy: by ?? this.ownerName(c), reason: c.pendingReason, changes: { added, removed, edited },
    });
    c.pendingReason = undefined;
    c.status = 'FINALIZED';
    c.version++;
    this.notifyFinalized(c, at);
    return this.database(me, id);
  }

  /** STU-12: a new draft. The last finalized revision stays official until this one is finalized. */
  startRevision(me: string | null, id: string, body: { version: number; reason: string }): StudentDatabase {
    const c = this.owned(me, id);
    if (c.status !== 'FINALIZED') throw new MockError(409, 'INVALID_STATE', 'A revision is already in progress.');
    this.checkVersion(body.version, c.version);
    if (!(body.reason ?? '').trim()) throw new MockError(400, 'VALIDATION_FAILED', 'Say why the records are being revised.');
    c.status = 'DRAFT';
    c.revision++;
    c.pendingReason = body.reason.trim();
    c.version++;
    return this.database(me, id);
  }

  /** STU-13 */
  revisions(me: string | null, id: string): StudentRevision[] {
    const c = this.owned(me, id);
    return c.revisions.map(r => ({
      revision: r.revision, ...(r.reason ? { reason: r.reason } : {}), strength: r.data.length,
      finalizedAt: r.finalizedAt, finalizedBy: r.finalizedBy, changes: { ...r.changes },
    })).reverse();
  }

  /** STU-14 */
  acceptance(me: string | null, id: string): ClassAcceptance {
    const c = this.owned(me, id);
    return {
      rows: this.acceptanceRows(c),
      corrections: structuredClone(c.corrections).map(({ key: _key, ...x }) => x).reverse(),
    };
  }

  /** STU-15 */
  resolveCorrection(me: string | null, id: string, correctionId: string, body: { note: string }): CorrectionRequest {
    const c = this.owned(me, id);
    const x = c.corrections.find(y => y.correctionId === correctionId);
    if (!x) throw new MockError(404, 'NOT_FOUND', 'That correction request doesn’t exist.');
    if (x.status === 'RESOLVED') throw new MockError(409, 'INVALID_STATE', 'This request is already resolved.');
    if (!(body.note ?? '').trim()) throw new MockError(400, 'VALIDATION_FAILED', 'Say how it was resolved.');
    x.status = 'RESOLVED';
    x.resolvedAt = now();
    x.resolutionNote = body.note.trim();
    const { key: _key, ...out } = x;
    return structuredClone(out);
  }

  /* ------------------------------ Open Electives ------------------------------ */

  /** ELE-1 */
  electives(me: string | null, id: string): ElectiveBoard {
    const c = this.owned(me, id);
    const official = this.requireOfficial(c);
    const students = official.data;
    const year = this.yearRef(c);
    const lastList = c.electives.revisions[c.electives.revisions.length - 1];
    const teaching = this.hooks.teaching(c.academicYearId, CLASS_SEMESTERS[c.classCode]);
    const slots: ElectiveSlot[] = this.slotSources(c).map(s => {
      const rule = this.rule(c, s.slotKey);
      const picks = c.electives.picks[s.slotKey] ?? {};
      const counts = students.map(st => (picks[st.studentId] ?? []).filter(k => s.options.some(o => o.subjectKey === k)));
      return {
        slotKey: s.slotKey, slotName: s.slotName, semesterNumber: s.semesterNumber, groupCode: s.groupCode, syllabusDeclared: s.syllabusDeclared, rule,
        options: s.options.map(o => ({
          subjectKey: o.subjectKey, course: { ...o.course },
          faculty: teaching.filter(t => t.subjectKey === o.subjectKey).map(t => ({ fullName: t.fullName, email: t.email })),
          strength: counts.filter(p => p.includes(o.subjectKey)).length,
        })),
        allocatedStudents: counts.filter(p => p.length).length,
        unallocatedStudents: counts.filter(p => p.length < rule.minChoices).length,
        overAllocatedStudents: counts.filter(p => p.length > rule.maxChoices).length,
      };
    });
    const stale = !!lastList && lastList.data.studentRevision !== official.revision;
    const issues: ElectiveIssue[] = [];
    if (!slots.length) issues.push({ code: 'NO_ELECTIVES', severity: 'ERROR', message: 'The load distribution has no elective options for this class yet.' });
    if (stale) issues.push({ code: 'STUDENTS_REVISED', severity: c.electives.status === 'FINALIZED' ? 'ERROR' : 'WARNING', message: `The student records are now at revision ${official.revision}. Check the allocations and finalize again.` });
    for (const s of slots) {
      if (s.unallocatedStudents) issues.push({ code: 'UNALLOCATED', severity: 'ERROR', slotKey: s.slotKey, message: `${s.slotName}: ${s.unallocatedStudents} ${s.unallocatedStudents === 1 ? 'student has' : 'students have'} fewer than ${s.rule.minChoices} ${s.rule.minChoices === 1 ? 'choice' : 'choices'}.` });
      if (s.overAllocatedStudents) issues.push({ code: 'TOO_MANY_CHOICES', severity: 'ERROR', slotKey: s.slotKey, message: `${s.slotName}: ${s.overAllocatedStudents} ${s.overAllocatedStudents === 1 ? 'student has' : 'students have'} more than ${s.rule.maxChoices} ${s.rule.maxChoices === 1 ? 'choice' : 'choices'}.` });
      if (!s.syllabusDeclared) issues.push({ code: 'SYLLABUS_NOT_DECLARED', severity: 'WARNING', slotKey: s.slotKey, message: `${s.slotName}: Semester ${ROMAN[s.semesterNumber]}’s syllabus isn’t declared yet, so its options can still change.` });
      const noFaculty = s.options.filter(o => !o.faculty.length && o.strength);
      if (noFaculty.length) issues.push({ code: 'NO_FACULTY', severity: 'WARNING', slotKey: s.slotKey, message: `${s.slotName}: ${noFaculty.map(o => o.course.courseCode).join(', ')} ${noFaculty.length === 1 ? 'has' : 'have'} no faculty yet. They get the list once allocated.` });
    }
    return {
      classRecordId: id, className: this.className(c.classCode), academicYear: year, status: c.electives.status,
      revision: c.electives.revision, version: c.electives.version,
      ...(lastList ? { officialRevision: lastList.revision, finalizedAt: lastList.finalizedAt, finalizedBy: lastList.finalizedBy } : {}),
      studentRevision: official.revision, strength: students.length, stale, slots, issues,
      canFinalize: c.electives.status === 'DRAFT' && !!slots.length && !issues.some(i => i.severity === 'ERROR' && i.code !== 'STUDENTS_REVISED'),
    };
  }

  /** ELE-2 */
  electiveStudents(me: string | null, id: string, slotKey: string): ElectiveStudentRow[] {
    const c = this.owned(me, id);
    const official = this.requireOfficial(c);
    this.slot(c, slotKey);
    const picks = c.electives.picks[slotKey] ?? {};
    return [...official.data].sort(byRoll).map(s => ({
      studentId: s.studentId, rollNumber: s.rollNumber, prn: s.prn, fullName: fullName(s), subjectKeys: [...(picks[s.studentId] ?? [])],
    }));
  }

  /** ELE-3 */
  setElectiveChoices(me: string | null, id: string, slotKey: string, studentId: string, body: { subjectKeys: string[] }): ElectiveStudentRow {
    const c = this.owned(me, id);
    if (c.electives.status !== 'DRAFT') throw this.lockedElectives();
    const official = this.requireOfficial(c);
    const slot = this.slot(c, slotKey);
    const s = official.data.find(x => x.studentId === studentId);
    if (!s) throw new MockError(404, 'NOT_FOUND', 'That student isn’t on the official list.');
    const unknown = body.subjectKeys.find(k => !slot.options.some(o => o.subjectKey === k));
    if (unknown) throw new MockError(400, 'VALIDATION_FAILED', 'That subject isn’t an option of this elective.');
    (c.electives.picks[slotKey] ??= {})[studentId] = [...new Set(body.subjectKeys)];
    c.electives.version++;
    return { studentId, rollNumber: s.rollNumber, prn: s.prn, fullName: fullName(s), subjectKeys: [...c.electives.picks[slotKey][studentId]] };
  }

  /** ELE-4 */
  setElectiveRule(me: string | null, id: string, slotKey: string, body: { minChoices: number; maxChoices: number }): ElectiveBoard {
    const c = this.owned(me, id);
    if (c.electives.status !== 'DRAFT') throw this.lockedElectives();
    this.requireOfficial(c);
    const slot = this.slot(c, slotKey);
    const { minChoices, maxChoices } = body;
    if (!Number.isInteger(minChoices) || !Number.isInteger(maxChoices) || minChoices < 0 || maxChoices < 1 || minChoices > maxChoices || maxChoices > slot.options.length) {
      throw new MockError(400, 'VALIDATION_FAILED', `Choices must run from 0 up to the ${slot.options.length} options offered, with the minimum no higher than the maximum.`);
    }
    c.electives.rules[slotKey] = { minChoices, maxChoices };
    c.electives.version++;
    return this.electives(me, id);
  }

  /** ELE-5 */
  electiveTemplate(me: string | null, id: string): ExportFile {
    const c = this.owned(me, id);
    return this.hooks.sheetFile(`file-electives-template-${id}`, `Electives_template_${c.classCode}.xlsx`, 'Electives', [[...ELECTIVE_COLUMNS]], [16, 20, 18]);
  }

  /** ELE-6: every row must match the official list. A row's course decides its elective. */
  importElectives(me: string | null, id: string, fileName: string, sheet: string[][]): SheetImportPreview {
    const c = this.owned(me, id);
    if (c.electives.status !== 'DRAFT') throw this.lockedElectives();
    const official = this.requireOfficial(c);
    const options = this.slotSources(c).flatMap(s => s.options.map(o => ({ slotKey: s.slotKey, ...o })));
    const [header = [], ...body] = sheet;
    const index = this.mapHeader(header, [
      { key: 'roll', label: ELECTIVE_COLUMNS[0], aliases: ['roll no', 'roll no.', 'roll'] },
      { key: 'prn', label: ELECTIVE_COLUMNS[1], aliases: ['prn'] },
      { key: 'code', label: ELECTIVE_COLUMNS[2], aliases: ['course', 'elective code', 'subject code'] },
    ]);
    const missing = (['roll', 'prn', 'code'] as const).map((k, i) => index[k] === undefined ? ELECTIVE_COLUMNS[i] : '').filter(Boolean);
    const fileErrors = missing.length ? [`These columns are missing: ${missing.join(', ')}.`] : [];
    const rows: SheetImportPreview['rows'] = [];
    const accepted: { rowNumber: number; studentId: string; slotKey: string; subjectKey: string }[] = [];
    if (!fileErrors.length) {
      const dataRows = body.map((cells, i) => ({ cells, rowNumber: i + 2 })).filter(r => r.cells.some(x => (x ?? '').trim()));
      if (!dataRows.length) fileErrors.push('The file has no rows.');
      for (const { cells, rowNumber } of dataRows) {
        const roll = (cells[index['roll']!] ?? '').trim();
        const prn = (cells[index['prn']!] ?? '').trim();
        const code = (cells[index['code']!] ?? '').trim();
        const student = official.data.find(s => sameKey(s.rollNumber) === sameKey(roll));
        const option = options.find(o => sameKey(o.course.courseCode) === sameKey(code));
        const errors: string[] = [];
        if (!student) errors.push(`Roll number ${roll || '(blank)'} isn’t on the official student list.`);
        else if (sameKey(student.prn) !== sameKey(prn)) errors.push(`PRN ${prn || '(blank)'} doesn’t match roll number ${roll} on the official list.`);
        if (!option) errors.push(`Course ${code || '(blank)'} isn’t an elective option of this class.`);
        const repeated = !errors.length && accepted.some(a => a.studentId === student!.studentId && a.subjectKey === option!.subjectKey);
        if (repeated) errors.push('This student and course appear earlier in the file.');
        if (!errors.length) accepted.push({ rowNumber, studentId: student!.studentId, slotKey: option!.slotKey, subjectKey: option!.subjectKey });
        rows.push({ rowNumber, cells: [roll, prn, code], status: repeated ? 'DUPLICATE_IN_FILE' : errors.length ? 'INVALID' : 'VALID', errors, warnings: [] });
      }
    }
    const preview = this.preview(fileName, [...ELECTIVE_COLUMNS], fileErrors, rows);
    this.imports.set(preview.importId, {
      classRecordId: id, kind: 'ELECTIVES', preview, expiresAt: Date.now() + 30 * 60_000,
      apply: () => {
        // A student in the file gets exactly the choices the file lists for that elective.
        const seen = new Set<string>();
        for (const a of accepted) {
          const picks = (c.electives.picks[a.slotKey] ??= {});
          const key = `${a.slotKey}|${a.studentId}`;
          if (!seen.has(key)) { picks[a.studentId] = []; seen.add(key); }
          picks[a.studentId].push(a.subjectKey);
        }
        c.electives.version++;
      },
    });
    return structuredClone(preview);
  }

  /** ELE-7: elective by elective; one elective's list when `subjectKey` is sent. */
  exportElectives(me: string | null, id: string, subjectKey?: string): ExportFile {
    const c = this.owned(me, id);
    const official = this.requireOfficial(c);
    const year = this.yearRef(c);
    const rows: string[][] = [['Elective', 'Course Code', 'Course Name', 'Roll Number', 'PRN Number', 'Student Name', 'Email', 'Semester']];
    for (const s of this.slotSources(c)) {
      for (const o of s.options.filter(x => !subjectKey || x.subjectKey === subjectKey)) {
        for (const st of [...official.data].sort(byRoll).filter(x => c.electives.picks[s.slotKey]?.[x.studentId]?.includes(o.subjectKey))) {
          rows.push([s.slotName, o.course.courseCode, o.course.courseName, st.rollNumber, st.prn, fullName(st), st.email, ROMAN[s.semesterNumber]]);
        }
      }
    }
    return this.hooks.sheetFile(`file-electives-${id}`, `Electives_${c.classCode}_${year.name}.xlsx`, 'Electives', rows, [30, 14, 34, 14, 18, 26, 32, 10]);
  }

  /** ELE-9 */
  finalizeElectives(me: string | null, id: string, body: { version: number }, at = now()): ElectiveBoard {
    const c = this.owned(me, id);
    if (c.electives.status !== 'DRAFT') throw new MockError(409, 'ALREADY_FINALIZED', 'These allocations are already finalized.');
    this.checkVersion(body.version, c.electives.version);
    const board = this.electives(me, id);
    if (!board.canFinalize) {
      const first = board.issues.find(i => i.severity === 'ERROR');
      throw new MockError(409, 'ELECTIVES_INVALID', first?.message ?? 'The allocations can’t be finalized yet.');
    }
    c.electives.revisions.push({
      revision: c.electives.revision, finalizedAt: at, finalizedBy: this.ownerName(c),
      data: { picks: structuredClone(c.electives.picks), studentRevision: board.studentRevision },
    });
    c.electives.status = 'FINALIZED';
    c.electives.version++;
    this.notifyElectives(c, at);
    return this.electives(me, id);
  }

  /** ELE-10 */
  reviseElectives(me: string | null, id: string, body: { version: number }): ElectiveBoard {
    const c = this.owned(me, id);
    if (c.electives.status !== 'FINALIZED') throw new MockError(409, 'INVALID_STATE', 'A revision is already in progress.');
    this.checkVersion(body.version, c.electives.version);
    c.electives.status = 'DRAFT';
    c.electives.revision++;
    c.electives.version++;
    return this.electives(me, id);
  }

  /* ------------------------------ Faculty review ------------------------------ */

  /** SRF-1: every finalized list for what the signed-in faculty member teaches. */
  myReviews(me: string | null): StudentRecordReview[] {
    if (!me) return [];
    return [...this.classes.values()].flatMap(c => this.reviewTargets(c).filter(t => t.email === me).map(t => this.reviewOf(c, t, me)))
      .sort((a, b) => b.finalizedAt.localeCompare(a.finalizedAt));
  }

  /** SRF-2 */
  myReview(me: string | null, reviewId: string): StudentRecordReview {
    const r = this.myReviews(me).find(x => x.reviewId === reviewId);
    if (!r) throw new MockError(403, 'FORBIDDEN', 'This list isn’t for a subject you teach.');
    return r;
  }

  /** SRF-3 */
  reviewStudents(me: string | null, reviewId: string, q: { search?: string; page?: number; size?: number } = {}): Page<RosterStudent> {
    const { c, target } = this.resolveReview(me, reviewId);
    const term = sameKey(q.search ?? '');
    const all = this.listOf(c, target)
      .filter(s => !term || sameKey(fullName(s)).includes(term) || sameKey(s.rollNumber).includes(term) || sameKey(s.prn).includes(term));
    const size = Math.max(1, q.size ?? 25);
    const page = Math.max(0, q.page ?? 0);
    return { content: all.slice(page * size, page * size + size).map(toRoster), page, size, totalElements: all.length, totalPages: Math.max(1, Math.ceil(all.length / size)) };
  }

  /** SRF-4: accepting a revision moves that faculty member's workbook onto it. */
  acceptReview(me: string | null, reviewId: string, body: { revision: number }): StudentRecordReview {
    const { c, target } = this.resolveReview(me, reviewId);
    const latest = this.latestRevision(c, target);
    if (body.revision !== latest) {
      throw new MockError(409, 'STALE_REVISION', `Revision ${latest} has replaced the one you were looking at. Review the latest list.`);
    }
    if (c.accepted[target.key]?.revision === latest) throw new MockError(409, 'ALREADY_FINALIZED', 'You have already accepted this revision.');
    c.accepted[target.key] = { revision: latest, at: now() };
    return this.reviewOf(c, target, me!);
  }

  /** SRF-5 */
  requestCorrection(me: string | null, reviewId: string, body: { revision: number; message: string }): StudentRecordReview {
    const { c, target } = this.resolveReview(me, reviewId);
    const message = (body.message ?? '').trim();
    if (!message) throw new MockError(400, 'VALIDATION_FAILED', 'Say what needs correcting.');
    if (message.length > 1000) throw new MockError(400, 'VALIDATION_FAILED', 'Keep it under 1000 characters.');
    const f = this.hooks.faculty().find(x => x.email === me);
    c.corrections.push({
      key: target.key, correctionId: `cor-${++this.seq}`, kind: target.kind, ...(target.kind === 'ELECTIVE' ? { subject: target.subjects[0] } : {}),
      from: { fullName: f?.fullName ?? target.fullName, email: me! }, revision: body.revision, message, status: 'OPEN', createdAt: now(),
    });
    return this.reviewOf(c, target, me!);
  }

  /** WB-3: which list a course's workbook uses. Matches a course the demo backend serves by its code. */
  studentData(me: string | null, offeringId: string, courseCode?: string): StudentDataStatus | null {
    for (const c of this.classes.values()) {
      const t = this.hooks.teaching(c.academicYearId, CLASS_SEMESTERS[c.classCode])
        .find(x => x.email === me && (x.offeringId === offeringId || (!!courseCode && x.courseCode === courseCode)));
      if (!t) continue;
      const className = this.className(c.classCode);
      const source = t.subjectKey ? 'ELECTIVE' : 'CLASS';
      const target = this.reviewTargets(c).find(x => x.email === me && (t.subjectKey ? x.subjectKey === t.subjectKey : x.kind === 'CLASS'));
      if (!target) return { source, className, state: 'NOT_FINALIZED' };
      const latest = this.latestRevision(c, target);
      const accepted = c.accepted[target.key];
      const reviewId = this.reviewId(target.key);
      if (!accepted) return { source, className, state: 'NOT_ACCEPTED', latestRevision: latest, reviewId };
      return {
        source, className, state: accepted.revision === latest ? 'CURRENT' : 'OUTDATED', revisionInUse: accepted.revision,
        latestRevision: latest, strength: this.listOf(c, target, accepted.revision).length, reviewId,
      };
    }
    return null;
  }

  /** The students a workbook shows: only what its faculty member accepted. Null until then. */
  acceptedRoster(me: string | null, offeringId: string, courseCode?: string): RosterStudent[] | null {
    for (const c of this.classes.values()) {
      const t = this.hooks.teaching(c.academicYearId, CLASS_SEMESTERS[c.classCode])
        .find(x => x.email === me && (x.offeringId === offeringId || (!!courseCode && x.courseCode === courseCode)));
      if (!t) continue;
      const target = this.reviewTargets(c).find(x => x.email === me && (t.subjectKey ? x.subjectKey === t.subjectKey : x.kind === 'CLASS'));
      const accepted = target && c.accepted[target.key];
      return accepted ? this.listOf(c, target, accepted.revision).map(toRoster) : null;
    }
    return null;
  }

  /* ------------------------------ Demo data ------------------------------ */

  /** What the department did before the demo starts. TY's students are the Computer Networks workbook's. */
  seedDemo(ids: { rohan: string; priya: string; amit: string }, firstClass: { rollNumber: string; studentName?: string }[]): void {
    const sneha = this.hooks.coordinator.email;
    const [last, current] = ['ay-2025-26', 'ay-2026-27'];
    this.assign(sneha, { academicYearId: last, classCode: 'SY', facultyUserId: ids.priya }, '2025-06-20T09:00:00Z');
    this.assign(sneha, { academicYearId: last, classCode: 'TY', facultyUserId: ids.amit }, '2025-06-20T09:05:00Z');
    this.assign(sneha, { academicYearId: current, classCode: 'TY', facultyUserId: ids.amit }, '2026-06-15T09:00:00Z');
    this.assign(sneha, { academicYearId: current, classCode: 'TY', facultyUserId: ids.priya }, '2026-06-22T11:00:00Z');
    this.assign(sneha, { academicYearId: current, classCode: 'BE', facultyUserId: ids.rohan }, '2026-06-15T09:10:00Z');

    const ty = this.record('TY', current);
    ty.students = firstClass.map((s, i) => demoStudent(s.rollNumber, s.studentName ?? `Student ${i + 1}`, i, 'TY'));
    const priyaEmail = this.hooks.faculty().find(f => f.userId === ids.priya)!.email;
    this.finalizeStudents(priyaEmail, ty.classRecordId, { version: ty.version }, undefined, '2026-07-02T10:30:00Z');

    const be = this.record('BE', current);
    be.students = BE_NAMES.map((n, i) => demoStudent(`23ECB${String(i + 1).padStart(3, '0')}`, n, i, 'BE'));
    // A real first draft: a repeated roll number, a mistyped email, a short number and a blank field.
    be.students[4].rollNumber = be.students[3].rollNumber;
    be.students[7].email = 'isha.gaikwad.wit.edu';
    be.students[9].phone = '98765';
    be.students[11].fatherPhone = '';
    be.version++;
  }

  /* ------------------------------ Internals ------------------------------ */

  private className(code: ClassCode): string { return `${code} ${this.hooks.department.shortName}`; }

  private year(id?: string): AcademicYearOption {
    const years = this.hooks.years();
    const y = id ? years.find(x => x.academicYearId === id) : years.find(x => x.isCurrent);
    if (!y) throw new MockError(404, 'NOT_FOUND', 'That academic year doesn’t exist.');
    return y;
  }

  private yearRef(c: ClassData): AcademicYearRef {
    const y = this.year(c.academicYearId);
    return { academicYearId: y.academicYearId, name: y.name };
  }

  private active(code: ClassCode, yearId: string): ClassAssignment | undefined {
    return this.assignments.find(a => a.classCode === code && a.academicYear.academicYearId === yearId && a.status === 'ACTIVE');
  }

  private requireCoordinator(me: string | null): void {
    if (me !== this.hooks.coordinator.email) throw new MockError(403, 'FORBIDDEN', 'Only the departmental Co-ordinator can do this.');
  }

  private record(code: ClassCode, yearId: string): ClassData {
    const classRecordId = `class-${code}-${yearId}`;
    let c = this.classes.get(classRecordId);
    if (!c) {
      c = {
        classRecordId, classCode: code, academicYearId: yearId, status: 'DRAFT', revision: 1, version: 1, students: [], revisions: [],
        electives: { status: 'DRAFT', revision: 1, version: 1, rules: {}, picks: {}, revisions: [] }, accepted: {}, corrections: [],
      };
      this.classes.set(classRecordId, c);
    }
    return c;
  }

  /** Only the class's current Class Co-ordinator. The server checks this on every §21.2 and §21.3 call. */
  private owned(me: string | null, id: string): ClassData {
    const c = this.classes.get(id);
    if (!c) throw new MockError(404, 'NOT_FOUND', 'That class doesn’t exist.');
    if (this.active(c.classCode, c.academicYearId)?.faculty.email !== me) {
      throw new MockError(403, 'FORBIDDEN', 'Only this class’s Class Co-ordinator can open its student records.');
    }
    return c;
  }

  private editable(me: string | null, id: string): ClassData {
    const c = this.owned(me, id);
    if (c.status !== 'DRAFT') throw this.lockedStudents();
    return c;
  }

  private lockedStudents(): MockError {
    return new MockError(409, 'STUDENTS_LOCKED', 'These records are finalized. Start a revision to change them.');
  }

  private lockedElectives(): MockError {
    return new MockError(409, 'ELECTIVES_LOCKED', 'These allocations are finalized. Start a revision to change them.');
  }

  private checkVersion(sent: number, current: number): void {
    if (sent !== current) throw new MockError(409, 'VERSION_CONFLICT', 'These records changed since you opened them. Reload and check again.');
  }

  private ownerName(c: ClassData): string {
    return this.active(c.classCode, c.academicYearId)?.faculty.fullName ?? '';
  }

  private official(c: ClassData) { return c.revisions[c.revisions.length - 1]; }

  private requireOfficial(c: ClassData) {
    const o = this.official(c);
    if (!o) throw new MockError(409, 'STAGE_LOCKED', 'Finalize the student records first. Elective allocations use the official list.');
    return o;
  }

  private studentRecord(s: StoredStudent, c: ClassData): StudentRecord {
    return { ...structuredClone(s), fullName: fullName(s), issues: studentIssues(s, c.students.filter(o => o.studentId !== s.studentId)) };
  }

  private allIssues(c: ClassData): StudentValidationReport['issues'] {
    return c.students.flatMap(s => this.studentRecord(s, c).issues.map(i => ({ ...i, studentId: s.studentId, rollNumber: s.rollNumber, fullName: fullName(s) })));
  }

  private assignmentEmail(name: string, className: string, yearName: string, semesters: number[], at: string): ClassAssignment['email'] {
    const sem = semesters.map(n => `Semester ${n}`).join(' and ');
    return {
      subjectLine: `Class Co-ordinator Assignment – ${className} – Academic Year ${yearName}`,
      body: `Dear ${name},\n\nYou have been assigned as the Class Co-ordinator for ${className} for the academic year ${yearName}.\n\nYour assignment covers ${sem}.\n\nYour responsibilities include:\n- Maintaining student records.\n- Finalizing the class student database.\n- Managing Open Elective student allocations.\n- Coordinating student record distribution with faculty teaching the class.\n\nPlease access the Faculty Dashboard to manage your responsibilities: [faculty dashboard link]\n\nRegards,\nDepartmental Co-ordinator`,
      status: 'SENT', sentAt: at,
    };
  }

  private mapHeader<K extends string>(header: string[], columns: { key: K; label: string; aliases: string[] }[]): Partial<Record<K, number>> {
    const names = header.map(h => sameKey(h).replace(/\s+/g, ' '));
    const index: Partial<Record<K, number>> = {};
    for (const c of columns) {
      const i = names.findIndex(n => n === sameKey(c.label) || c.aliases.includes(n));
      if (i >= 0) index[c.key] = i;
    }
    return index;
  }

  private preview(fileName: string, columns: string[], fileErrors: string[], rows: SheetImportPreview['rows']): SheetImportPreview {
    return {
      importId: `imp-${++this.seq}`, fileName, columns, fileErrors, rows,
      counts: {
        valid: rows.filter(r => r.status === 'VALID').length, invalid: rows.filter(r => r.status === 'INVALID').length,
        duplicateInFile: rows.filter(r => r.status === 'DUPLICATE_IN_FILE').length, alreadyExists: rows.filter(r => r.status === 'ALREADY_EXISTS').length,
      },
    };
  }

  private slotSources(c: ClassData): ElectiveSlotSource[] {
    return this.hooks.electiveSlots(c.academicYearId, CLASS_SEMESTERS[c.classCode]);
  }

  private slot(c: ClassData, slotKey: string): ElectiveSlotSource {
    const s = this.slotSources(c).find(x => x.slotKey === slotKey);
    if (!s) throw new MockError(404, 'NOT_FOUND', 'That elective isn’t in this class’s load distribution.');
    return s;
  }

  private rule(c: ClassData, slotKey: string) {
    return { ...(c.electives.rules[slotKey] ?? { minChoices: 1, maxChoices: 1 }) };
  }

  /**
   * Who a finalized list goes to. Non-elective subjects share the class list;
   * each elective option has its own list, so its faculty never see other electives' students.
   */
  private reviewTargets(c: ClassData): ReviewTarget[] {
    const teaching = this.hooks.teaching(c.academicYearId, CLASS_SEMESTERS[c.classCode]);
    const out: ReviewTarget[] = [];
    if (this.official(c)) {
      const byEmail = new Map<string, TeachingRecord[]>();
      for (const t of teaching.filter(x => !x.subjectKey)) byEmail.set(t.email, [...(byEmail.get(t.email) ?? []), t]);
      for (const [email, list] of byEmail) {
        out.push({
          key: `CLASS||${email}`, kind: 'CLASS', email, fullName: list[0].fullName,
          subjects: list.map(t => ({ courseCode: t.courseCode, courseName: t.courseName })),
        });
      }
    }
    if (c.electives.revisions.length) {
      for (const t of teaching.filter(x => x.subjectKey)) {
        out.push({
          key: `ELECTIVE|${t.subjectKey}|${t.email}`, kind: 'ELECTIVE', email: t.email, fullName: t.fullName, subjectKey: t.subjectKey,
          subjects: [{ courseCode: t.courseCode, courseName: t.courseName }],
        });
      }
    }
    return out;
  }

  private latestRevision(c: ClassData, t: ReviewTarget): number {
    return t.kind === 'CLASS' ? this.official(c).revision : c.electives.revisions[c.electives.revisions.length - 1].revision;
  }

  private listOf(c: ClassData, t: ReviewTarget, revision?: number): StoredStudent[] {
    if (t.kind === 'CLASS') {
      const r = revision ? c.revisions.find(x => x.revision === revision)! : this.official(c);
      return [...r.data].sort(byRoll);
    }
    const list = revision ? c.electives.revisions.find(x => x.revision === revision)! : c.electives.revisions[c.electives.revisions.length - 1];
    const students = c.revisions.find(r => r.revision === list.data.studentRevision)!.data;
    const inSlot = Object.values(list.data.picks);
    return students.filter(s => inSlot.some(p => p[s.studentId]?.includes(t.subjectKey!))).sort(byRoll);
  }

  private reviewId(key: string): string {
    let id = this.reviewIds.get(key);
    if (!id) { id = `rev-${++this.seq}`; this.reviewIds.set(key, id); }
    return id;
  }

  private statusOf(c: ClassData, t: ReviewTarget): ReviewStatus {
    const latest = this.latestRevision(c, t);
    if (c.accepted[t.key]?.revision === latest) return 'ACCEPTED';
    return c.corrections.some(x => x.key === t.key && x.status === 'OPEN' && x.revision === latest) ? 'CORRECTION_REQUESTED' : 'PENDING';
  }

  private reviewOf(c: ClassData, t: ReviewTarget, me: string): StudentRecordReview {
    const revision = this.latestRevision(c, t);
    const final = t.kind === 'CLASS' ? this.official(c) : c.electives.revisions[c.electives.revisions.length - 1];
    const accepted = c.accepted[t.key];
    return {
      reviewId: this.reviewId(t.key), kind: t.kind, className: this.className(c.classCode), academicYear: this.yearRef(c),
      subjects: structuredClone(t.subjects), revision, strength: this.listOf(c, t).length,
      finalizedAt: final.finalizedAt, finalizedBy: final.finalizedBy, status: this.statusOf(c, t),
      ...(accepted ? { acceptedRevision: accepted.revision, acceptedAt: accepted.at } : {}),
      myCorrections: structuredClone(c.corrections).filter(x => x.key === t.key && x.from.email === me).map(({ key: _key, ...x }) => x).reverse(),
    };
  }

  private resolveReview(me: string | null, reviewId: string): { c: ClassData; target: ReviewTarget } {
    this.myReviews(me); // ids are handed out here, so an id from this list always resolves
    for (const c of this.classes.values()) {
      const target = this.reviewTargets(c).find(t => t.email === me && this.reviewIds.get(t.key) === reviewId);
      if (target) return { c, target };
    }
    throw new MockError(403, 'FORBIDDEN', 'This list isn’t for a subject you teach.');
  }

  private acceptanceRows(c: ClassData): ClassAcceptanceRow[] {
    return this.reviewTargets(c).map(t => ({
      kind: t.kind, subjects: structuredClone(t.subjects), faculty: { fullName: t.fullName, email: t.email },
      revision: this.latestRevision(c, t), status: this.statusOf(c, t),
      ...(c.accepted[t.key] ? { acceptedRevision: c.accepted[t.key].revision, acceptedAt: c.accepted[t.key].at } : {}),
      emailStatus: 'SENT' as const,
    }));
  }

  private notifyFinalized(c: ClassData, at: string): void {
    const year = this.yearRef(c);
    const name = this.className(c.classCode);
    const official = this.official(c);
    for (const t of this.reviewTargets(c).filter(x => x.kind === 'CLASS')) {
      this.sentEmails.push({
        to: t.email, at,
        subjectLine: `Student records finalized – ${name} – Academic Year ${year.name}`,
        body: `Dear ${t.fullName},\n\nThe student records of ${name} for ${year.name} are finalized: revision ${official.revision}, ${official.data.length} students, on ${at.slice(0, 10)}.\n\nReview and accept them to use them in your workbook: [review link]\n\nRegards,\n${official.finalizedBy}\nClass Co-ordinator, ${name}`,
      });
    }
  }

  private notifyElectives(c: ClassData, at: string): void {
    const year = this.yearRef(c);
    const name = this.className(c.classCode);
    for (const t of this.reviewTargets(c).filter(x => x.kind === 'ELECTIVE')) {
      const count = this.listOf(c, t).length;
      this.sentEmails.push({
        to: t.email, at,
        subjectLine: `Elective student list – ${t.subjects[0].courseName} – ${name}`,
        body: `Dear ${t.fullName},\n\nThe student list for ${t.subjects[0].courseName}, ${name}, ${year.name}, is finalized with ${count} students.\n\nReview and accept it: [review link]\n\nRegards,\n${this.ownerName(c)}\nClass Co-ordinator, ${name}`,
      });
    }
  }
}

interface ReviewTarget {
  key: string;
  kind: 'CLASS' | 'ELECTIVE';
  email: string;
  fullName: string;
  subjectKey?: string;
  subjects: { courseCode: string; courseName: string }[];
}

const toRoster = (s: StoredStudent): RosterStudent => ({
  studentId: s.studentId, rollNumber: s.rollNumber, prn: s.prn, fullName: fullName(s), email: s.email,
});

const STUDENT_ALIASES: Partial<Record<StudentField, string[]>> = {
  rollNumber: ['roll no', 'roll no.', 'roll'],
  phone: ['phone number', 'phone', 'mobile', 'mobile number', 'contact'],
  email: ['email id', 'email address'],
  prn: ['prn', 'prn no', 'prn no.'],
  motherName: ['mother name'],
  fatherName: ['father name'],
  motherPhone: ['mother phone', 'mother phone number', 'mother\'s phone'],
  fatherPhone: ['father phone', 'father phone number', 'father\'s phone'],
  permanentAddress: ['address'],
  homeTown: ['hometown'],
};

const ELECTIVE_COLUMNS = ['Roll Number', 'PRN Number', 'Course Code'];

const BE_NAMES = [
  'Aarohi Patwardhan', 'Advait Ghorpade', 'Bhavana Nalawade', 'Chaitanya Karve', 'Devika Rane', 'Eshan Mohite', 'Gauri Thorat', 'Isha Gaikwad',
  'Jay Ranade', 'Ketaki Sathe', 'Manas Dange', 'Nikita Phadke', 'Ojas Wagh', 'Prachi Khot', 'Rutuja Apte', 'Saurabh Lele', 'Tanmay Bapat', 'Uma Joglekar',
];

/** Made-up details for the demo. */
function demoStudent(rollNumber: string, name: string, i: number, batch: string): StoredStudent {
  const [firstName, ...rest] = name.split(' ');
  const lastName = rest.join(' ');
  const phone = (base: number) => `9${String(base + i).padStart(9, '0')}`;
  const slug = `${firstName}.${lastName}`.toLowerCase().replace(/[^a-z.]/g, '');
  return {
    studentId: `stu-${batch}-${i + 1}`, firstName, lastName, rollNumber, email: `${slug}${i + 1}@students.example.edu`, phone: phone(555000100),
    motherName: `Sunita ${lastName}`, fatherName: `Ramesh ${lastName}`, motherPhone: phone(555000300), fatherPhone: phone(555000500),
    prn: `2023${batch === 'TY' ? '05' : '07'}${String(i + 1).padStart(6, '0')}`, permanentAddress: `${i + 12}, Station Road, Solapur`, homeTown: 'Solapur',
  };
}
