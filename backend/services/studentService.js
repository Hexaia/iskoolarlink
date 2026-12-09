// backend/services/studentService.js
// Student Management (A02 directory, A11 profile, A13 add, archive).
//
// Rules:
//   - "Add new student" creates the student record AND sends the normal
//     invitation email (invitationService), so every student in the
//     directory has a real account that they activate themselves.
//   - Department, program and year level are locked while the student
//     has an application in review or a current-term enrollment, so the
//     record never disagrees with an approved enrollment.
//   - Archiving hides the record from the directory and blocks sign-in.
//     Applications, enrollments and grades are never deleted.
//   - Every change is written to the audit log.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit, diffFields, fmt } = require('../utils/audit');
const { getCurrentTerm, termLabel } = require('./portalService');
const { listTerms, listPrograms } = require('./sectionService');
const { createInvitation } = require('./invitationService');

const PAGE_SIZE = 10;

// One status per student for the chosen term. An enrollment row wins
// (approved / enrolled / dropped / withdrawn), then the application.
const STATUS_SQL = `COALESCE(se.status,
  CASE WHEN ea.id IS NULL THEN 'not_applied'
       WHEN ea.status = 'draft' THEN 'not_submitted'
       ELSE ea.status END)`;

const STATUSES = [
  'enrolled', 'approved', 'under_review', 'pending', 'for_compliance',
  'rejected', 'not_submitted', 'not_applied', 'dropped', 'withdrawn',
];

const IN_REVIEW = ['pending', 'under_review', 'for_compliance'];

/** Filters and form choices for the directory and the add/edit forms. */
async function getOptions() {
  const [terms, programs, currentTerm] = await Promise.all([listTerms(), listPrograms(), getCurrentTerm()]);
  const [departments] = await pool.query(
    'SELECT id, code, name FROM departments WHERE is_active = 1 ORDER BY id'
  );
  return { departments, programs, terms, currentTerm, statuses: STATUSES };
}

/** The term to show statuses for: the one asked for, or the current one. */
async function pickTerm(termId) {
  if (termId) {
    const term = (await listTerms()).find((t) => t.id === Number(termId));
    if (!term) throw new AppError(404, 'Academic term not found.');
    return term;
  }
  const current = await getCurrentTerm();
  return current ? { id: current.id, label: current.label, isCurrent: true } : null;
}

/**
 * One page of the directory, sorted by last name.
 * @param filters { search?, departmentId?, programId?, status?, termId?, archived?, page? }
 */
async function listStudents({ search = '', departmentId, programId, status = '', termId, archived = false, page = 1 } = {}) {
  const term = await pickTerm(termId);
  const termKey = term ? term.id : 0; // 0 matches nothing: everyone is "not applied"

  // Directory (revision 8): active students first, archived students at the
  // bottom. The archive view shows archived only; a status filter (Enrolled,
  // Not yet enrolled, ...) shows active students only.
  const where = ['1 = 1'];
  const params = [];
  if (archived) where.push('s.is_archived = 1');
  else if (status) where.push('s.is_archived = 0');

  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(`(CONCAT(s.first_name, ' ', s.last_name) LIKE ? OR CONCAT(s.last_name, ', ', s.first_name) LIKE ?
                 OR s.student_number LIKE ? OR u.email LIKE ?)`);
    params.push(like, like, like, like);
  }
  if (departmentId) {
    where.push('s.department_id = ?');
    params.push(departmentId);
  }
  if (programId) {
    where.push('s.program_id = ?');
    params.push(programId);
  }
  if (status) {
    if (!STATUSES.includes(status)) throw new AppError(400, 'Unknown status.');
    where.push(`${STATUS_SQL} = ?`);
    params.push(status);
  }

  const fromSql = `
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN enrollment_applications ea ON ea.student_id = s.id AND ea.term_id = ?
       LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.term_id = ?
      WHERE ${where.join(' AND ')}`;
  const allParams = [termKey, termKey, ...params];

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${fromSql}`, allParams);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);

  const [students] = await pool.query(
    `SELECT s.id, s.student_number AS studentNumber, s.first_name AS firstName,
            s.middle_name AS middleName, s.last_name AS lastName, s.year_level AS yearLevel,
                        s.classification, d.code AS departmentCode, p.code AS programCode, p.name AS programName,
            u.status AS accountStatus, s.archived_at AS archivedAt, s.is_archived AS isArchived,
            ${STATUS_SQL} AS status
     ${fromSql}
      ORDER BY s.is_archived, s.last_name, s.first_name, s.id
      LIMIT ? OFFSET ?`,
    [...allParams, PAGE_SIZE, (safePage - 1) * PAGE_SIZE]
  );

  // Summary cards: always the whole school for this term, not the filters.
  const [[counts]] = await pool.query(
    `SELECT COALESCE(SUM(s.is_archived = 0), 0) AS active,
            COALESCE(SUM(s.is_archived = 0 AND se.status = 'enrolled'), 0) AS enrolled,
            COALESCE(SUM(s.is_archived = 1), 0) AS archived
       FROM students s
       LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.term_id = ?`,
    [termKey]
  );
  const active = Number(counts.active);
  const enrolled = Number(counts.enrolled);

  return {
    term,
    stats: { total: active, enrolled, notEnrolled: active - enrolled, archived: Number(counts.archived) },
    students,
    total,
    page: safePage,
    pageCount,
    pageSize: PAGE_SIZE,
  };
}

/** Why department/program/year or archiving are locked right now. */
async function findBlockers(db, studentId) {
  const current = await getCurrentTerm();
  const [inReview] = await db.query(
    `SELECT ea.reference_no AS referenceNo, ea.status, t.academic_year, t.semester
       FROM enrollment_applications ea JOIN academic_terms t ON t.id = ea.term_id
      WHERE ea.student_id = ? AND ea.status IN (?)`,
    [studentId, IN_REVIEW]
  );
  let enrollment = null;
  if (current) {
    const [[row]] = await db.query(
      `SELECT status FROM student_enrollments
        WHERE student_id = ? AND term_id = ? AND status IN ('approved', 'enrolled')`,
      [studentId, current.id]
    );
    enrollment = row || null;
  }

  const blockers = [];
  for (const app of inReview) {
    blockers.push(`Application ${app.referenceNo} (${termLabel(app)}) is still in review.`);
  }
  if (enrollment) {
    blockers.push(enrollment.status === 'enrolled'
      ? `The student is enrolled for ${current.label}.`
      : `The student is approved for ${current.label} and waiting for a section.`);
  }
  return blockers;
}

/** Everything the profile page (A11) shows. */
async function getStudent(studentId) {
  const [[row]] = await pool.query(
    `SELECT s.id, s.user_id AS userId, s.student_number AS studentNumber, s.classification,
            s.first_name AS firstName, s.middle_name AS middleName, s.last_name AS lastName,
            DATE_FORMAT(s.birth_date, '%Y-%m-%d') AS birthDate, s.gender,
            s.contact_number AS contactNumber, s.home_address AS homeAddress,
            s.emergency_contact_name AS emergencyName,
            s.emergency_contact_relationship AS emergencyRelationship,
            s.emergency_contact_number AS emergencyNumber,
            s.department_id AS departmentId, d.code AS departmentCode, d.name AS departmentName,
            s.program_id AS programId, p.code AS programCode, p.name AS programName,
            s.year_level AS yearLevel, s.student_type AS studentType, s.is_irregular AS isIrregular,
            s.is_archived AS isArchived, s.archived_at AS archivedAt, archiver.display_name AS archivedByName,
            s.created_at AS createdAt,
            u.email, u.status AS accountStatus, u.last_login_at AS lastLoginAt
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN users archiver ON archiver.id = s.archived_by
      WHERE s.id = ?`,
    [studentId]
  );
  if (!row) throw new AppError(404, 'Student record not found.');
  row.isArchived = Number(row.isArchived) === 1;
    row.isIrregular = Number(row.isIrregular) === 1;

  // Status for the current term (same rule as the directory).
  const current = await getCurrentTerm();
  let currentStatus = 'not_applied';
  if (current) {
    const [[s]] = await pool.query(
      `SELECT ${STATUS_SQL} AS status
         FROM students st
         LEFT JOIN enrollment_applications ea ON ea.student_id = st.id AND ea.term_id = ?
         LEFT JOIN student_enrollments se ON se.student_id = st.id AND se.term_id = ?
        WHERE st.id = ?`,
      [current.id, current.id, studentId]
    );
    currentStatus = s.status;
  }

  // Enrollment history: one row per term the student applied for.
  const [historyRows] = await pool.query(
    `SELECT ea.id AS applicationId, ea.reference_no AS referenceNo, ea.status AS applicationStatus,
            ea.submitted_at AS submittedAt, t.academic_year, t.semester, t.is_current AS isCurrent,
            se.status AS enrollmentStatus, se.year_level AS yearLevel,
            p.code AS programCode, sec.name AS sectionName
       FROM enrollment_applications ea
       JOIN academic_terms t ON t.id = ea.term_id
       LEFT JOIN student_enrollments se ON se.application_id = ea.id
       LEFT JOIN programs p ON p.id = se.program_id
       LEFT JOIN sections sec ON sec.id = se.section_id
      WHERE ea.student_id = ?
      ORDER BY t.academic_year DESC, FIELD(t.semester, 'midyear', 'second', 'first')`,
    [studentId]
  );
  const enrollmentHistory = historyRows.map((h) => ({
    applicationId: h.applicationId,
    referenceNo: h.referenceNo,
    termLabel: termLabel(h),
    isCurrent: Number(h.isCurrent) === 1,
    applicationStatus: h.applicationStatus,
    enrollmentStatus: h.enrollmentStatus,
    yearLevel: h.yearLevel,
    programCode: h.programCode,
    sectionName: h.sectionName,
    submittedAt: h.submittedAt,
  }));

  // Recent changes to this record.
  const [activity] = await pool.query(
    `SELECT a.action, a.summary, a.created_at AS createdAt, actor.display_name AS actorName
       FROM audit_logs a LEFT JOIN users actor ON actor.id = a.actor_user_id
      WHERE a.entity_type = 'student' AND a.entity_id = ?
      ORDER BY a.id DESC LIMIT 8`,
    [studentId]
  );

  const blockers = await findBlockers(pool, studentId);
  return {
    student: row,
    currentTerm: current ? { id: current.id, label: current.label } : null,
    currentStatus,
    enrollmentHistory,
    activity,
    academicLocked: blockers.length > 0,
    canArchive: !row.isArchived && blockers.length === 0,
    blockers,
  };
}

/** Checks that the program is active and belongs to the department. */
async function checkProgram(db, departmentId, programId, { allowInactiveId } = {}) {
  if (!departmentId && !programId) return;
  if (!departmentId || !programId) {
    throw new AppError(400, 'Choose both a department and a program.', {
      [departmentId ? 'programId' : 'departmentId']: 'Choose one.',
    });
  }
  const [[program]] = await db.query(
    'SELECT id, department_id AS departmentId, is_active AS isActive FROM programs WHERE id = ?',
    [programId]
  );
  if (!program) throw new AppError(400, 'Program not found.', { programId: 'Choose a program.' });
  if (program.departmentId !== Number(departmentId)) {
    throw new AppError(400, 'That program belongs to another department.', {
      programId: 'Choose a program from the selected department.',
    });
  }
  if (Number(program.isActive) !== 1 && program.id !== allowInactiveId) {
    throw new AppError(400, 'That program is closed.', { programId: 'This program is not accepting students.' });
  }
}

/**
 * Admin action (A13): create a student record and send the invitation.
 * Fields were already checked by the route.
 */
async function createStudent(data, adminUserId, req) {
  await checkProgram(pool, data.departmentId, data.programId);

  const result = await createInvitation(
    {
      role: 'student',
      firstName: data.firstName,
      middleName: data.middleName,
      lastName: data.lastName,
      email: data.email,
      studentNumber: data.studentNumber,
      profile: {
        birthDate: data.birthDate,
        gender: data.gender || null,
        contactNumber: data.contactNumber,
        homeAddress: data.homeAddress,
        emergencyName: data.emergencyName,
        emergencyRelationship: data.emergencyRelationship,
        emergencyNumber: data.emergencyNumber,
        departmentId: data.departmentId,
        programId: data.programId,
        yearLevel: data.yearLevel,
      },
    },
    adminUserId,
    req
  );

  await logAudit({
    actorUserId: adminUserId,
    action: 'student.created',
    entityType: 'student',
    entityId: result.studentId,
    summary: `Added student record ${result.studentNumber} for ${data.firstName} ${data.lastName}`,
    details: { userId: result.userId },
    req,
  });

  return result;
}

const EDIT_FIELDS = [
  ['firstName', 'first_name'], ['middleName', 'middle_name'], ['lastName', 'last_name'],
  ['birthDate', 'birth_date'], ['gender', 'gender'], ['contactNumber', 'contact_number'],
  ['homeAddress', 'home_address'], ['emergencyName', 'emergency_contact_name'],
  ['emergencyRelationship', 'emergency_contact_relationship'],
  ['emergencyNumber', 'emergency_contact_number'],
  ['departmentId', 'department_id'], ['programId', 'program_id'], ['yearLevel', 'year_level'],
];
const ACADEMIC = ['departmentId', 'programId', 'yearLevel'];

// What the Activity log shows for "Edit information" (before → after).
const LOG_FIELDS = [
  ['first_name', 'First name'], ['middle_name', 'Middle name'], ['last_name', 'Last name'],
  ['birth_date', 'Date of birth'], ['gender', 'Gender'], ['contact_number', 'Contact number'],
  ['home_address', 'Home address'], ['emergency_contact_name', 'Emergency contact'],
  ['emergency_contact_relationship', 'Relationship'], ['emergency_contact_number', 'Emergency number'],
  ['department', 'Department'], ['program', 'Program'], ['year_level', 'Year level', fmt.year],
];
async function logSnapshot(conn, studentId) {
  const [[row]] = await conn.query(
    `SELECT s.first_name, s.middle_name, s.last_name, DATE_FORMAT(s.birth_date, '%Y-%m-%d') AS birth_date,
            s.gender, s.contact_number, s.home_address, s.emergency_contact_name,
            s.emergency_contact_relationship, s.emergency_contact_number,
            d.code AS department, p.code AS program, s.year_level
       FROM students s
       LEFT JOIN departments d ON d.id = s.department_id
       LEFT JOIN programs p ON p.id = s.program_id
      WHERE s.id = ?`,
    [studentId]
  );
  return row;
}

/** Admin action (A11 "Edit information"). Fields were checked by the route. */
async function updateStudent(studentId, data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[current]] = await conn.query(
      `SELECT id, user_id, is_archived, first_name, middle_name, last_name,
              DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date, gender, contact_number, home_address,
              emergency_contact_name, emergency_contact_relationship, emergency_contact_number,
              department_id, program_id, year_level
         FROM students WHERE id = ? FOR UPDATE`,
      [studentId]
    );
    if (!current) throw new AppError(404, 'Student record not found.');
    if (Number(current.is_archived) === 1) {
      throw new AppError(409, 'This record is archived. Restore it before editing.');
    }

    // Empty optional values are saved as "not given".
    const next = {};
    for (const [key] of EDIT_FIELDS) {
      const v = data[key];
      next[key] = v === undefined || v === '' ? null : v;
    }

    const changed = EDIT_FIELDS
      .filter(([key, column]) => String(next[key] ?? '') !== String(current[column] ?? ''))
      .map(([key]) => key);
    if (changed.length === 0) return { changed: [] };

    const academicChanged = changed.filter((k) => ACADEMIC.includes(k));
    if (academicChanged.length > 0) {
      const blockers = await findBlockers(conn, studentId);
      if (blockers.length > 0) {
        const msg = 'Locked while an application is in review or the student is enrolled this term.';
        throw new AppError(409, `Department, program and year level cannot change now. ${blockers[0]}`,
          Object.fromEntries(academicChanged.map((k) => [k, msg])));
      }
      await checkProgram(conn, next.departmentId, next.programId, { allowInactiveId: current.program_id });
    }

    const snapshotBefore = await logSnapshot(conn, studentId);
    await conn.query(
      `UPDATE students SET ${EDIT_FIELDS.map(([, column]) => `${column} = ?`).join(', ')} WHERE id = ?`,
      [...EDIT_FIELDS.map(([key]) => next[key]), studentId]
    );
    await conn.query('UPDATE users SET display_name = ? WHERE id = ?',
      [`${next.firstName} ${next.lastName}`, current.user_id]);

    await logAudit(
      {
        actorUserId: adminUserId,
        action: 'student.updated',
        entityType: 'student',
        entityId: studentId,
        summary: `Updated the record of ${next.firstName} ${next.lastName}`,
        details: { changed, changes: diffFields(LOG_FIELDS, snapshotBefore, await logSnapshot(conn, studentId)) },
        req,
      },
      conn
    );
    return { changed };
  });
}
/**
 * Admin action (revision 7B): mark a student as irregular or regular.
 * Irregular students choose their own classes in their next enrollment
 * application; regular students get every class of their section.
 * An enrollment already approved this term is not changed.
 */
async function setIrregular(studentId, irregular, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[student]] = await conn.query(
      'SELECT id, first_name, last_name, student_number, is_irregular, is_archived FROM students WHERE id = ? FOR UPDATE',
      [studentId]
    );
    if (!student) throw new AppError(404, 'Student record not found.');
    if (Number(student.is_archived) === 1) throw new AppError(409, 'Restore this record before changing it.');
    const value = irregular ? 1 : 0;
    if (Number(student.is_irregular) === value) return { isIrregular: Boolean(value), changed: false };

    await conn.query('UPDATE students SET is_irregular = ? WHERE id = ?', [value, studentId]);
    await logAudit(
      {
        actorUserId: adminUserId,
        action: value ? 'student.marked_irregular' : 'student.marked_regular',
        entityType: 'student',
        entityId: studentId,
        summary: `Marked ${student.first_name} ${student.last_name} (${student.student_number || 'no number yet'}) as ${value ? 'irregular' : 'regular'}`,
        req,
      },
      conn
    );
    return { isIrregular: Boolean(value), changed: true };
  });
}

/** Admin action: hide the record and block sign-in. History is kept. */
async function archiveStudent(studentId, reason, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[student]] = await conn.query(
      'SELECT id, user_id, first_name, last_name, student_number, is_archived FROM students WHERE id = ? FOR UPDATE',
      [studentId]
    );
    if (!student) throw new AppError(404, 'Student record not found.');
    if (Number(student.is_archived) === 1) throw new AppError(409, 'This record is already archived.');

    const blockers = await findBlockers(conn, studentId);
    if (blockers.length > 0) {
      throw new AppError(409, `This record cannot be archived yet. ${blockers.join(' ')}`);
    }

    await conn.query(
      'UPDATE students SET is_archived = 1, archived_at = NOW(), archived_by = ? WHERE id = ?',
      [adminUserId, studentId]
    );
    // An unused invitation link must stop working too.
    const [revoked] = await conn.query(
      `UPDATE invitations SET status = 'revoked', revoked_at = NOW(), revoked_by = ?
        WHERE user_id = ? AND status = 'pending'`,
      [adminUserId, student.user_id]
    );

    await logAudit(
      {
        actorUserId: adminUserId,
        action: 'student.archived',
        entityType: 'student',
        entityId: studentId,
        summary: `Archived the record of ${student.first_name} ${student.last_name} (${student.student_number})`,
        details: { reason, invitationsRevoked: revoked.affectedRows },
        req,
      },
      conn
    );
    return { isArchived: true };
  });
}

/** Admin action: bring an archived record back to the directory. */
async function restoreStudent(studentId, reason, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[student]] = await conn.query(
      `SELECT s.id, s.first_name, s.last_name, s.student_number, s.is_archived, u.status AS accountStatus
         FROM students s JOIN users u ON u.id = s.user_id
        WHERE s.id = ? FOR UPDATE`,
      [studentId]
    );
    if (!student) throw new AppError(404, 'Student record not found.');
    if (Number(student.is_archived) !== 1) throw new AppError(409, 'This record is not archived.');

    await conn.query(
      'UPDATE students SET is_archived = 0, archived_at = NULL, archived_by = NULL WHERE id = ?',
      [studentId]
    );
    await logAudit(
      {
        actorUserId: adminUserId,
        action: 'student.restored',
        entityType: 'student',
        entityId: studentId,
        summary: `Restored the record of ${student.first_name} ${student.last_name} (${student.student_number})`,
        details: { reason },
        req,
      },
      conn
    );
    // A never-activated account needs a fresh link from User Management.
    return { isArchived: false, needsNewInvitation: student.accountStatus === 'invited' };
  });
}

module.exports = {
  getOptions,
  listStudents,
  getStudent,
  createStudent,
  updateStudent,
  archiveStudent,
  restoreStudent,
  setIrregular,
  STATUSES,
};