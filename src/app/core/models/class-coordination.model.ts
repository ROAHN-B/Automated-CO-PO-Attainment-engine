/**
 * Class Co-ordinators, the official student database and Open Elective lists
 * (API_CONTRACT §21). Being a Class Co-ordinator is a responsibility on a faculty
 * account for one class and academic year, not a role or a separate login.
 */
import { ID, IsoDateTime } from './common.model';

export type ClassCode = 'SY' | 'TY' | 'BE';

export interface AcademicYearRef {
  academicYearId: ID;
  name: string;
}

export interface ClassEmail {
  subjectLine: string;
  /** The text as sent. Links appear as placeholders. */
  body: string;
  status: 'QUEUED' | 'SENT' | 'FAILED';
  sentAt: IsoDateTime;
}

/** One class, one academic year, one faculty member. Never overwritten: a change adds a new record. */
export interface ClassAssignment {
  assignmentId: ID;
  classCode: ClassCode;
  /** Built by the server: "TY E&CE". */
  className: string;
  academicYear: AcademicYearRef;
  semesterNumbers: number[];
  faculty: { userId: ID; fullName: string; email: string };
  status: 'ACTIVE' | 'REPLACED';
  /** True when the academic year is the institution's current one. */
  isCurrentYear: boolean;
  assignedBy: string;
  assignedAt: IsoDateTime;
  replacedAt?: IsoDateTime;
  email: ClassEmail;
}

export interface ClassCoordinatorBoard {
  department: { departmentId: ID; departmentName: string };
  academicYear: AcademicYearRef;
  classes: {
    classCode: ClassCode;
    className: string;
    semesterNumbers: number[];
    current?: ClassAssignment;
  }[];
}

export interface EligibleFaculty {
  userId: ID;
  fullName: string;
  email: string;
  /** Classes they already co-ordinate in this academic year. */
  coordinatedClasses: string[];
}

/** A class the signed-in faculty member co-ordinates. */
export interface MyClass {
  classRecordId: ID;
  classCode: ClassCode;
  className: string;
  academicYear: AcademicYearRef;
  semesterNumbers: number[];
  isCurrentYear: boolean;
}

/* ---------------------------------- Students ---------------------------------- */

export interface StudentInput {
  firstName: string;
  lastName: string;
  rollNumber: string;
  email: string;
  phone: string;
  motherName: string;
  fatherName: string;
  motherPhone: string;
  fatherPhone: string;
  prn: string;
  permanentAddress: string;
  homeTown: string;
}

export type StudentField = keyof StudentInput;

/** The Excel columns, in template order. */
export const STUDENT_COLUMNS: { field: StudentField; label: string }[] = [
  { field: 'firstName', label: 'First Name' },
  { field: 'lastName', label: 'Last Name' },
  { field: 'rollNumber', label: 'Roll Number' },
  { field: 'email', label: 'Email' },
  { field: 'phone', label: 'Contact Number' },
  { field: 'motherName', label: 'Mother\'s Name' },
  { field: 'fatherName', label: 'Father\'s Name' },
  { field: 'motherPhone', label: 'Mother\'s Phone Number' },
  { field: 'fatherPhone', label: 'Father\'s Phone Number' },
  { field: 'prn', label: 'PRN Number' },
  { field: 'permanentAddress', label: 'Permanent Address' },
  { field: 'homeTown', label: 'Home Town' },
];

export type StudentIssueCode =
  | 'MISSING_REQUIRED' | 'DUPLICATE_ROLL_NUMBER' | 'DUPLICATE_PRN' | 'INVALID_EMAIL' | 'INVALID_PHONE' | 'MISSING_INFORMATION';

export interface StudentIssue {
  field: StudentField;
  code: StudentIssueCode;
  /** ERROR blocks finalizing. WARNING doesn't: some students have no second parent's number. */
  severity: 'ERROR' | 'WARNING';
  message: string;
}

export interface StudentRecord extends StudentInput {
  studentId: ID;
  fullName: string;
  issues: StudentIssue[];
}

export interface StudentDatabase {
  classRecordId: ID;
  className: string;
  academicYear: AcademicYearRef;
  semesterNumbers: number[];
  /** FINALIZED is the official list. During a revision this is DRAFT and `officialRevision` stays in force. */
  status: 'DRAFT' | 'FINALIZED';
  revision: number;
  version: number;
  officialRevision?: number;
  strength: number;
  finalizedAt?: IsoDateTime;
  finalizedBy?: string;
  summary: { errors: number; warnings: number; studentsNeedingCorrection: number; canFinalize: boolean };
  openCorrections: number;
  acceptance: { total: number; accepted: number; pending: number };
}

export interface StudentValidationReport {
  canFinalize: boolean;
  strength: number;
  /** Problems with the list as a whole, e.g. no students yet. */
  blockers: string[];
  counts: Record<StudentIssueCode, number>;
  issues: (StudentIssue & { studentId: ID; rollNumber: string; fullName: string })[];
}

export interface StudentRevision {
  revision: number;
  reason?: string;
  strength: number;
  finalizedAt: IsoDateTime;
  finalizedBy: string;
  changes: { added: number; removed: number; edited: number };
}

export interface StudentQuery {
  search?: string;
  filter?: 'ALL' | 'NEEDS_CORRECTION';
  page?: number;
  size?: number;
}

/* ---------------------------------- Excel ---------------------------------- */

/** The preview shared by the student and elective imports. Nothing is saved until the commit. */
export interface SheetImportPreview {
  importId: ID;
  fileName: string;
  columns: string[];
  /** Problems with the file itself, e.g. a missing column. Nothing can be imported while any exist. */
  fileErrors: string[];
  rows: {
    rowNumber: number;
    cells: string[];
    status: 'VALID' | 'INVALID' | 'DUPLICATE_IN_FILE' | 'ALREADY_EXISTS';
    errors: string[];
    warnings: string[];
  }[];
  counts: { valid: number; invalid: number; duplicateInFile: number; alreadyExists: number };
}

export interface SheetImportResult {
  imported: number;
  skipped: number;
}

/* ---------------------------------- Open Electives ---------------------------------- */

export interface ElectiveOption {
  subjectKey: ID;
  course: { courseCode: string; courseName: string };
  faculty: { fullName: string; email: string }[];
  strength: number;
}

/** One choice students make, from the coordinator's load distribution. */
export interface ElectiveSlot {
  slotKey: ID;
  slotName: string;
  semesterNumber: number;
  groupCode: string;
  /** False while the semester's syllabus isn't declared: its options can still change. */
  syllabusDeclared: boolean;
  rule: { minChoices: number; maxChoices: number };
  options: ElectiveOption[];
  allocatedStudents: number;
  unallocatedStudents: number;
  overAllocatedStudents: number;
}

export interface ElectiveIssue {
  code: 'UNALLOCATED' | 'TOO_MANY_CHOICES' | 'NO_FACULTY' | 'SYLLABUS_NOT_DECLARED' | 'STUDENTS_REVISED' | 'NO_ELECTIVES';
  severity: 'ERROR' | 'WARNING';
  message: string;
  slotKey?: ID;
}

export interface ElectiveBoard {
  classRecordId: ID;
  className: string;
  academicYear: AcademicYearRef;
  status: 'DRAFT' | 'FINALIZED';
  revision: number;
  version: number;
  officialRevision?: number;
  finalizedAt?: IsoDateTime;
  finalizedBy?: string;
  /** The finalized student revision every count here is based on. */
  studentRevision: number;
  strength: number;
  /** True when the student records were revised after this list was finalized. */
  stale: boolean;
  slots: ElectiveSlot[];
  issues: ElectiveIssue[];
  canFinalize: boolean;
}

export interface ElectiveStudentRow {
  studentId: ID;
  rollNumber: string;
  prn: string;
  fullName: string;
  subjectKeys: ID[];
}

/* ---------------------------------- Faculty review ---------------------------------- */

export type ReviewStatus = 'PENDING' | 'ACCEPTED' | 'CORRECTION_REQUESTED';

export interface CorrectionRequest {
  correctionId: ID;
  kind: 'CLASS' | 'ELECTIVE';
  subject?: { courseCode: string; courseName: string };
  from: { fullName: string; email: string };
  revision: number;
  message: string;
  status: 'OPEN' | 'RESOLVED';
  createdAt: IsoDateTime;
  resolvedAt?: IsoDateTime;
  resolutionNote?: string;
}

/** A finalized list waiting on, or accepted by, one faculty member. This is their in-app notification. */
export interface StudentRecordReview {
  reviewId: ID;
  kind: 'CLASS' | 'ELECTIVE';
  className: string;
  academicYear: AcademicYearRef;
  /** The subjects this list is for. ELECTIVE: exactly one, and the list holds only its students. */
  subjects: { courseCode: string; courseName: string }[];
  revision: number;
  strength: number;
  finalizedAt: IsoDateTime;
  finalizedBy: string;
  status: ReviewStatus;
  /** The revision their workbook uses; absent until the first acceptance. */
  acceptedRevision?: number;
  acceptedAt?: IsoDateTime;
  myCorrections: CorrectionRequest[];
}

/** What teaching faculty see of a student. Parents' details and addresses stay with the Class Co-ordinator. */
export interface RosterStudent {
  studentId: ID;
  rollNumber: string;
  prn: string;
  fullName: string;
  email: string;
}

export interface ClassAcceptanceRow {
  kind: 'CLASS' | 'ELECTIVE';
  subjects: { courseCode: string; courseName: string }[];
  faculty: { fullName: string; email: string };
  revision: number;
  status: ReviewStatus;
  acceptedRevision?: number;
  acceptedAt?: IsoDateTime;
  emailStatus: 'QUEUED' | 'SENT' | 'FAILED';
}

export interface ClassAcceptance {
  rows: ClassAcceptanceRow[];
  corrections: CorrectionRequest[];
}

/** Whether a course's workbook is on the latest approved student list (WB-3). */
export interface StudentDataStatus {
  source: 'CLASS' | 'ELECTIVE';
  className: string;
  state: 'NOT_FINALIZED' | 'NOT_ACCEPTED' | 'CURRENT' | 'OUTDATED';
  revisionInUse?: number;
  latestRevision?: number;
  /** Students in the revision in use. */
  strength?: number;
  reviewId?: ID;
}
