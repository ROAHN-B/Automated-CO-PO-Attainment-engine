import { CoordinationMockStore } from '../../core/mocks/coordination.mock';
import { MockError } from '../../core/mocks/mock-error';
import { readXlsx, writeXlsx } from '../../core/mocks/xlsx-lite';
import { STUDENT_COLUMNS, StudentInput } from '../../core/models/class-coordination.model';

function errorOf(fn: () => unknown): MockError {
  try { fn(); } catch (e) { return e as MockError; }
  throw new Error('expected an error');
}

const COORDINATOR = 'coordinator@wit.edu';
const YEAR = 'ay-2026-27';
const LAST_YEAR = 'ay-2025-26';

const student = (n: number, over: Partial<StudentInput> = {}): StudentInput => ({
  firstName: `First${n}`, lastName: `Last${n}`, rollNumber: `R${String(n).padStart(3, '0')}`, email: `s${n}@students.example.edu`,
  phone: '9876543210', motherName: 'Mother', fatherName: 'Father', motherPhone: '9876543211', fatherPhone: '9876543212',
  prn: `PRN${n}`, permanentAddress: '1 Road', homeTown: 'Solapur', ...over,
});

describe('Class Co-ordinators, student records and electives (API_CONTRACT §21)', () => {
  let store: CoordinationMockStore;
  let classes: CoordinationMockStore['classes'];
  let priya: { userId: string; email: string };
  let amit: { userId: string; email: string };

  const facultyByEmail = (email: string) => store.facultyList({ size: 100 }).content.find(f => f.email === email)!;

  beforeEach(() => {
    store = new CoordinationMockStore({ demoHistory: false });
    classes = store.classes;
    priya = facultyByEmail('priya.deshpande@wit.edu');
    amit = facultyByEmail('amit.patil@wit.edu');
  });

  const assign = (who: { userId: string }, classCode: 'SY' | 'TY' | 'BE' = 'BE', academicYearId = YEAR) =>
    classes.assign(COORDINATOR, { academicYearId, classCode, facultyUserId: who.userId });

  describe('assignment', () => {
    it('covers both semesters of the year and emails the class, year and semesters', () => {
      const a = assign(priya, 'TY');
      expect(a.className).toBe('TY E&CE');
      expect(a.semesterNumbers).toEqual([5, 6]);
      expect(a.email.subjectLine).toBe('Class Co-ordinator Assignment – TY E&CE – Academic Year 2026-27');
      expect(a.email.body).toContain('Semester 5 and Semester 6');
      expect(a.email.body).not.toMatch(/password/i);
    });

    it('keeps the earlier record when changed, and refuses the same person without another email', () => {
      const first = assign(priya);
      assign(amit);
      const history = classes.history(COORDINATOR, { classCode: 'BE' });
      expect(history.map(h => [h.faculty.userId, h.status])).toEqual(jasmine.arrayWithExactContents([[priya.userId, 'REPLACED'], [amit.userId, 'ACTIVE']]));
      expect(history.find(h => h.assignmentId === first.assignmentId)!.replacedAt).toBeTruthy();
      expect(classes.sentEmails.filter(e => e.to === priya.email).length).toBe(1);
      expect(errorOf(() => assign(amit)).errorCode).toBe('ALREADY_ASSIGNED');
      expect(classes.history(COORDINATOR, { classCode: 'BE' }).length).toBe(2);
    });

    it('treats each academic year separately', () => {
      assign(priya, 'BE', LAST_YEAR);
      assign(amit, 'BE', YEAR);
      expect(classes.board(COORDINATOR, LAST_YEAR).classes.find(c => c.classCode === 'BE')!.current!.faculty.userId).toBe(priya.userId);
      expect(classes.board(COORDINATOR, YEAR).classes.find(c => c.classCode === 'BE')!.current!.faculty.userId).toBe(amit.userId);
      expect(classes.history(COORDINATOR).every(h => h.status === 'ACTIVE')).toBeTrue();
    });

    it('is only for the departmental Co-ordinator, who can’t pick themselves', () => {
      expect(errorOf(() => classes.board(priya.email)).status).toBe(403);
      expect(errorOf(() => classes.assign(priya.email, { academicYearId: YEAR, classCode: 'BE', facultyUserId: priya.userId })).status).toBe(403);
      const self = facultyByEmail(COORDINATOR);
      expect(errorOf(() => assign(self)).errorCode).toBe('SELF_ASSIGNMENT');
      expect(classes.eligibleFaculty(COORDINATOR).some(f => f.email === COORDINATOR)).toBeFalse();
    });

    it('adds the assignment to the faculty sheet, keeping the earlier columns', async () => {
      assign(priya, 'BE', LAST_YEAR);
      assign(priya, 'TY');
      const rows = await readXlsx(await (await fetch(store.facultyExport().downloadUrl)).arrayBuffer());
      const col = (name: string) => rows[0].indexOf(name);
      const row = rows.find(r => r[col('Email ID')] === priya.email)!;
      expect(rows[0].slice(0, 8)).toEqual(['First Name', 'Last Name', 'Email ID', 'Phone Number', 'Status', 'Sign-in', 'Subjects', 'Weekly Hours']);
      expect([row[col('Class Co-ordinator')], row[col('Class')], row[col('Academic Year')], row[col('Semesters')]]).toEqual(['Yes', 'TY E&CE', '2026-27', 'V, VI']);
      expect(row[col('Earlier Class Co-ordinator Assignments')]).toContain('BE E&CE 2025-26');
      expect(rows.find(r => r[col('Email ID')] === amit.email)![col('Class Co-ordinator')]).toBe('No');
    });

    it('marks the faculty list', () => {
      assign(priya, 'TY');
      expect(facultyByEmail(priya.email).classCoordinator).toEqual([{ className: 'TY E&CE', academicYearName: '2026-27', semesterNumbers: [5, 6] }]);
      expect(facultyByEmail(amit.email).classCoordinator).toBeUndefined();
    });
  });

  describe('student records', () => {
    let id: string;
    const fill = (n: number) => { for (let i = 1; i <= n; i++) classes.addStudent(priya.email, id, student(i)); };
    const finalize = () => classes.finalizeStudents(priya.email, id, { version: classes.database(priya.email, id).version });

    beforeEach(() => {
      assign(priya);
      id = classes.myClasses(priya.email)[0].classRecordId;
    });

    it('is limited to the class’s current Class Co-ordinator', () => {
      expect(errorOf(() => classes.students(amit.email, id)).status).toBe(403);
      assign(amit);
      expect(errorOf(() => classes.students(priya.email, id)).status).toBe(403);
      expect(classes.myClasses(priya.email)).toEqual([]);
      expect(classes.students(amit.email, id).totalElements).toBe(0);
    });

    it('finds duplicate rolls and PRNs, bad emails and phones, and blocks finalizing until fixed', () => {
      classes.addStudent(priya.email, id, student(1));
      const dup = classes.addStudent(priya.email, id, student(2, { rollNumber: 'r001', prn: 'PRN1', email: 'nope', phone: '123' }));
      expect(dup.issues.map(i => i.code).sort()).toEqual(['DUPLICATE_PRN', 'DUPLICATE_ROLL_NUMBER', 'INVALID_EMAIL', 'INVALID_PHONE']);
      const v = classes.validation(priya.email, id);
      expect(v.canFinalize).toBeFalse();
      expect(v.counts.DUPLICATE_ROLL_NUMBER).toBe(2);
      expect(errorOf(finalize).errorCode).toBe('STUDENT_RECORDS_INVALID');
      classes.updateStudent(priya.email, id, dup.studentId, student(2));
      expect(classes.validation(priya.email, id).canFinalize).toBeTrue();
    });

    it('lets missing parent details through as warnings, but not required fields', () => {
      const s = classes.addStudent(priya.email, id, student(1, { fatherPhone: '', homeTown: '' }));
      expect(s.issues.every(i => i.severity === 'WARNING')).toBeTrue();
      expect(classes.validation(priya.email, id).canFinalize).toBeTrue();
      classes.updateStudent(priya.email, id, s.studentId, { prn: '' });
      expect(classes.validation(priya.email, id).counts.MISSING_REQUIRED).toBe(1);
      expect(classes.validation(priya.email, id).canFinalize).toBeFalse();
    });

    it('refuses to finalize an empty list', () => {
      expect(errorOf(finalize).errorCode).toBe('STUDENT_RECORDS_INVALID');
    });

    it('searches, and filters to what needs correcting', () => {
      fill(3);
      classes.addStudent(priya.email, id, student(4, { email: 'bad' }));
      expect(classes.students(priya.email, id, { search: 'PRN2' }).totalElements).toBe(1);
      expect(classes.students(priya.email, id, { search: 'r003' }).totalElements).toBe(1);
      expect(classes.students(priya.email, id, { search: 'first1' }).totalElements).toBe(1);
      expect(classes.students(priya.email, id, { filter: 'NEEDS_CORRECTION' }).content.map(s => s.rollNumber)).toEqual(['R004']);
    });

    it('previews an import, maps columns by name, and saves only valid rows on commit', async () => {
      classes.addStudent(priya.email, id, student(1));
      const header = [...STUDENT_COLUMNS.map(c => c.label)].reverse();
      const row = (s: StudentInput) => STUDENT_COLUMNS.map(c => s[c.field]).reverse();
      const sheet = await readXlsx(await writeXlsx('Students', [header, row(student(2)), row(student(2)), row(student(1)), row(student(3, { email: 'bad' }))]).arrayBuffer());
      const p = classes.importStudents(priya.email, id, 'class.xlsx', sheet);
      expect(p.counts).toEqual({ valid: 1, invalid: 1, duplicateInFile: 1, alreadyExists: 1 });
      expect(classes.database(priya.email, id).strength).toBe(1);
      expect(classes.commitImport(priya.email, id, p.importId)).toEqual({ imported: 1, skipped: 3 });
      expect(classes.database(priya.email, id).strength).toBe(2);
    });

    it('reports a missing column instead of guessing', () => {
      const p = classes.importStudents(priya.email, id, 'class.xlsx', [['First Name', 'Roll Number'], ['A', '1']]);
      expect(p.fileErrors[0]).toContain('PRN Number');
      expect(errorOf(() => classes.commitImport(priya.email, id, p.importId)).status).toBe(422);
    });

    it('exports the twelve columns', async () => {
      fill(1);
      const rows = await readXlsx(await (await fetch(classes.exportStudents(priya.email, id).downloadUrl)).arrayBuffer());
      expect(rows[0]).toEqual(STUDENT_COLUMNS.map(c => c.label));
      expect(rows[1][2]).toBe('R001');
    });

    it('locks when finalized; a revision keeps the old list official until it’s finalized', () => {
      fill(2);
      const d = finalize();
      expect([d.status, d.officialRevision]).toEqual(['FINALIZED', 1]);
      const first = classes.students(priya.email, id).content[0];
      expect(errorOf(() => classes.updateStudent(priya.email, id, first.studentId, { homeTown: 'Pune' })).errorCode).toBe('STUDENTS_LOCKED');
      expect(errorOf(() => classes.deleteStudent(priya.email, id, first.studentId)).errorCode).toBe('STUDENTS_LOCKED');
      expect(errorOf(() => classes.startRevision(priya.email, id, { version: classes.database(priya.email, id).version, reason: ' ' })).status).toBe(400);

      const rev = classes.startRevision(priya.email, id, { version: classes.database(priya.email, id).version, reason: 'New admission' });
      expect([rev.status, rev.revision, rev.officialRevision]).toEqual(['DRAFT', 2, 1]);
      classes.addStudent(priya.email, id, student(3));
      classes.deleteStudent(priya.email, id, first.studentId);
      finalize();
      const [latest, oldest] = classes.revisions(priya.email, id);
      expect(latest.changes).toEqual({ added: 1, removed: 1, edited: 0 });
      expect(latest.reason).toBe('New admission');
      expect(oldest.strength).toBe(2);
    });

    it('refuses a stale version', () => {
      fill(1);
      const { version } = classes.database(priya.email, id);
      classes.addStudent(priya.email, id, student(2));
      expect(errorOf(() => classes.finalizeStudents(priya.email, id, { version })).errorCode).toBe('VERSION_CONFLICT');
    });
  });

  describe('with the POE demo data', () => {
    const ROHAN = 'faculty@wit.edu';
    const PRIYA = 'priya.deshpande@wit.edu';
    let demo: CoordinationMockStore;
    let c: CoordinationMockStore['classes'];
    let beId: string;

    const completeBe = () => {
      for (const s of c.students(ROHAN, beId, { filter: 'NEEDS_CORRECTION', size: 100 }).content) {
        c.deleteStudent(ROHAN, beId, s.studentId);
      }
      c.finalizeStudents(ROHAN, beId, { version: c.database(ROHAN, beId).version });
    };
    const allocateAll = () => {
      for (const s of c.electives(ROHAN, beId).slots) {
        for (const [i, r] of c.electiveStudents(ROHAN, beId, s.slotKey).entries()) {
          c.setElectiveChoices(ROHAN, beId, s.slotKey, r.studentId, { subjectKeys: [s.options[i % s.options.length].subjectKey] });
        }
      }
    };
    const nsReview = () => c.myReviews(ROHAN).find(r => r.subjects[0].courseCode === '23ECU7E23T')!;

    beforeEach(() => {
      demo = new CoordinationMockStore({ poeDemo: true });
      c = demo.classes;
      beId = c.myClasses(ROHAN).find(x => x.classCode === 'BE')!.classRecordId;
    });

    it('sends the class list to faculty teaching the class, and they see no parents’ details', () => {
      const r = c.myReviews(ROHAN).find(x => x.kind === 'CLASS')!;
      expect([r.className, r.status, r.revision]).toEqual(['TY E&CE', 'PENDING', 1]);
      const row = c.reviewStudents(ROHAN, r.reviewId).content[0];
      expect(Object.keys(row).sort()).toEqual(['email', 'fullName', 'prn', 'rollNumber', 'studentId']);
    });

    it('stops faculty opening a list that isn’t theirs', () => {
      const r = c.myReviews(ROHAN).find(x => x.kind === 'CLASS')!;
      expect(errorOf(() => c.reviewStudents('neha.bhosale@wit.edu', r.reviewId)).status).toBe(403);
      expect(errorOf(() => c.students(ROHAN, c.myClasses(PRIYA)[0].classRecordId)).status).toBe(403);
    });

    it('puts the workbook on what was accepted, and shows when a newer revision waits', () => {
      const tyId = c.myClasses(PRIYA)[0].classRecordId;
      expect(c.studentData(ROHAN, 'off-cs304')!.state).toBe('NOT_ACCEPTED');
      expect(c.acceptedRoster(ROHAN, 'off-cs304')).toBeNull();

      const r = c.myReviews(ROHAN).find(x => x.kind === 'CLASS')!;
      c.acceptReview(ROHAN, r.reviewId, { revision: 1 });
      const strength = r.strength;
      expect(c.studentData(ROHAN, 'off-cs304')).toEqual(jasmine.objectContaining({ state: 'CURRENT', revisionInUse: 1, strength }));

      c.startRevision(PRIYA, tyId, { version: c.database(PRIYA, tyId).version, reason: 'Late admission' });
      c.addStudent(PRIYA, tyId, student(99));
      expect(c.studentData(ROHAN, 'off-cs304')!.state).toBe('CURRENT');
      c.finalizeStudents(PRIYA, tyId, { version: c.database(PRIYA, tyId).version });

      expect(c.studentData(ROHAN, 'off-cs304')).toEqual(jasmine.objectContaining({ state: 'OUTDATED', revisionInUse: 1, latestRevision: 2 }));
      expect(c.acceptedRoster(ROHAN, 'off-cs304')!.length).toBe(strength);
      expect(errorOf(() => c.acceptReview(ROHAN, r.reviewId, { revision: 1 })).errorCode).toBe('STALE_REVISION');
      c.acceptReview(ROHAN, r.reviewId, { revision: 2 });
      expect(c.acceptedRoster(ROHAN, 'off-cs304')!.length).toBe(strength + 1);
    });

    it('carries correction requests to the Class Co-ordinator', () => {
      const tyId = c.myClasses(PRIYA)[0].classRecordId;
      const r = c.myReviews(ROHAN).find(x => x.kind === 'CLASS')!;
      expect(errorOf(() => c.requestCorrection(ROHAN, r.reviewId, { revision: 1, message: ' ' })).status).toBe(400);
      expect(c.requestCorrection(ROHAN, r.reviewId, { revision: 1, message: 'Roll 12 name misspelt' }).status).toBe('CORRECTION_REQUESTED');
      const a = c.acceptance(PRIYA, tyId);
      expect(a.corrections[0].message).toBe('Roll 12 name misspelt');
      expect(a.rows.find(x => x.faculty.email === ROHAN)!.status).toBe('CORRECTION_REQUESTED');
      expect(c.database(PRIYA, tyId).openCorrections).toBe(1);
      c.resolveCorrection(PRIYA, tyId, a.corrections[0].correctionId, { note: 'Fixed' });
      expect(c.database(PRIYA, tyId).openCorrections).toBe(0);
    });

    it('keeps electives closed until the student records are finalized', () => {
      expect(errorOf(() => c.electives(ROHAN, beId)).errorCode).toBe('STAGE_LOCKED');
    });

    it('takes elective subjects from the load distribution, and spots unallocated and over-allocated students', () => {
      completeBe();
      const b = c.electives(ROHAN, beId);
      expect(b.slots.flatMap(s => s.options.map(o => o.course.courseCode))).toContain('23ECU7E23T');
      const slot = b.slots.find(s => s.options.some(o => o.course.courseCode === '23ECU7E23T'))!;
      expect(slot.unallocatedStudents).toBe(b.strength);
      expect(b.canFinalize).toBeFalse();

      const [r] = c.electiveStudents(ROHAN, beId, slot.slotKey);
      c.setElectiveChoices(ROHAN, beId, slot.slotKey, r.studentId, { subjectKeys: slot.options.map(o => o.subjectKey) });
      const after = c.electives(ROHAN, beId).slots.find(s => s.slotKey === slot.slotKey)!;
      expect([after.allocatedStudents, after.overAllocatedStudents]).toEqual([1, 1]);
      expect(after.options.reduce((n, o) => n + o.strength, 0)).toBe(slot.options.length);
    });

    it('honours a slot’s rule, so an optional elective needs no choice', () => {
      completeBe();
      const slot = c.electives(ROHAN, beId).slots[0];
      expect(errorOf(() => c.setElectiveRule(ROHAN, beId, slot.slotKey, { minChoices: 2, maxChoices: 1 })).status).toBe(400);
      expect(errorOf(() => c.setElectiveRule(ROHAN, beId, slot.slotKey, { minChoices: 0, maxChoices: 99 })).status).toBe(400);
      const b = c.setElectiveRule(ROHAN, beId, slot.slotKey, { minChoices: 0, maxChoices: 1 });
      expect(b.slots[0].unallocatedStudents).toBe(0);
    });

    it('checks imported choices against the official list', () => {
      completeBe();
      const r = c.electiveStudents(ROHAN, beId, c.electives(ROHAN, beId).slots[0].slotKey)[0];
      const p = c.importElectives(ROHAN, beId, 'oe.xlsx', [
        ['Roll Number', 'PRN Number', 'Course Code'],
        [r.rollNumber, r.prn, '23ECU7E23T'],
        [r.rollNumber, r.prn, '23ECU7E23T'],
        [r.rollNumber, 'WRONG', '23ECU7E13T'],
        ['NOPE', r.prn, '23ECU7E23T'],
        [r.rollNumber, r.prn, 'NOT-A-COURSE'],
      ]);
      expect(p.counts).toEqual({ valid: 1, invalid: 3, duplicateInFile: 1, alreadyExists: 0 });
      c.commitImport(ROHAN, beId, p.importId);
      const slot = c.electives(ROHAN, beId).slots.find(s => s.options.some(o => o.course.courseCode === '23ECU7E23T'))!;
      expect(slot.allocatedStudents).toBe(1);
    });

    it('gives an elective’s faculty only their own students', async () => {
      completeBe();
      allocateAll();
      expect(c.electives(ROHAN, beId).canFinalize).toBeTrue();
      c.finalizeElectives(ROHAN, beId, { version: c.electives(ROHAN, beId).version });

      const board = c.electives(ROHAN, beId);
      const option = board.slots.flatMap(s => s.options).find(o => o.course.courseCode === '23ECU7E23T')!;
      const r = nsReview();
      expect([r.kind, r.strength]).toEqual(['ELECTIVE', option.strength]);
      expect(option.strength).toBeLessThan(board.strength);
      expect(c.reviewStudents(ROHAN, r.reviewId, { size: 100 }).totalElements).toBe(option.strength);
      expect(c.sentEmails.some(e => e.to === ROHAN && e.subjectLine.includes('Network Security'))).toBeTrue();

      c.acceptReview(ROHAN, r.reviewId, { revision: r.revision });
      expect(c.acceptedRoster(ROHAN, 'off-ec7e1')!.length).toBe(option.strength);
      expect(c.studentData(ROHAN, 'live-id', '23ECU7E23T')).toEqual(jasmine.objectContaining({ source: 'ELECTIVE', state: 'CURRENT' }));

      const rows = await readXlsx(await (await fetch(c.exportElectives(ROHAN, beId, option.subjectKey).downloadUrl)).arrayBuffer());
      expect(rows.length).toBe(option.strength + 1);
      expect(rows.slice(1).every(x => x[1] === '23ECU7E23T')).toBeTrue();
    });

    it('flags the elective lists when the student records move on', () => {
      completeBe();
      allocateAll();
      c.finalizeElectives(ROHAN, beId, { version: c.electives(ROHAN, beId).version });
      expect(errorOf(() => c.setElectiveChoices(ROHAN, beId, 'x', 'y', { subjectKeys: [] })).errorCode).toBe('ELECTIVES_LOCKED');

      c.startRevision(ROHAN, beId, { version: c.database(ROHAN, beId).version, reason: 'New student' });
      c.addStudent(ROHAN, beId, student(77));
      c.finalizeStudents(ROHAN, beId, { version: c.database(ROHAN, beId).version });
      const stale = c.electives(ROHAN, beId);
      expect(stale.stale).toBeTrue();
      expect(stale.issues.some(i => i.code === 'STUDENTS_REVISED')).toBeTrue();
      const revised = c.reviseElectives(ROHAN, beId, { version: stale.version });
      expect([revised.status, revised.revision, revised.officialRevision]).toEqual(['DRAFT', 2, 1]);
      expect(revised.canFinalize).toBeFalse();
      expect(nsReview().revision).toBe(1);
    });
  });
});
