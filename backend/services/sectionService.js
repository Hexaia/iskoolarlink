// backend/services/sectionService.js
// Classes and sections (A06), "Create section" (SECTION) and
// "Assign students to a section" (ASSIGN).
//
// Rules:
//   - a section belongs to one term, one program and one year level
//   - section names are unique within a term (e.g. only one "BSIT 1-A")
//   - capacity can never drop below the number of students already in it
//   - a student can only join a section that matches their approved
//     enrollment's term, program and year level, and only if a seat is free
//   - assigning a section makes the enrollment official ("enrolled")

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { notify } = require('./notificationService');
const { getCurrentTerm, termLabel } = require('./portalService');
const { irregularSeatsBySection } = require('./irregularService');

const PAGE_SIZE = 10;
// Students who hold a seat in a section.
const SEATED = "('approved', 'enrolled')";

/** Every academic term, newest first, for the filter and the form. */
async function listTerms() {
  const [rows] = await pool.query(
    `SELECT id, academic_year, semester, is_current
       FROM academic_terms
      ORDER BY academic_year DESC, FIELD(semester, 'midyear', 'second', 'first')`
  );
  return rows.map((t) => ({
    id: t.id,
    academicYear: t.academic_year,
    semester: t.semester,
    label: termLabel(t),
    isCurrent: Number(t.is_current) === 1,
  }));
}

/** Active programs with their department, for the filters and the form. */
async function listPrograms() {
  const [rows] = await pool.query(
    `SELECT p.id, p.code, p.name, d.id AS departmentId, d.code AS departmentCode
       FROM programs p JOIN departments d ON d.id = p.department_id
      WHERE p.is_active = 1
      ORDER BY d.id, p.id`
  );
  return rows;
}

/**
 * The section directory with its summary cards.
 * @param filters { termId?, departmentId?, programId?, yearLevel?, page? }
 */
async function listSections({ termId, departmentId, programId, yearLevel, page = 1 } = {}) {
  let term;
  if (termId) {
    term = (await listTerms()).find((t) => t.id === Number(termId));
    if (!term) throw new AppError(404, 'Academic term not found.');
  } else {
    term = await getCurrentTerm();
    if (!term) return { term: null, stats: emptyStats(), sections: [], total: 0, page: 1, pageCount: 1, pageSize: PAGE_SIZE };
  }

  const where = ['s.term_id = ?'];
  const params = [term.id];
  if (departmentId) { where.push('p.department_id = ?'); params.push(Number(departmentId)); }
  if (programId) { where.push('s.program_id = ?'); params.push(Number(programId)); }
  if (yearLevel) { where.push('s.year_level = ?'); params.push(Number(yearLevel)); }
  const whereSql = where.join(' AND ');

  // One query gives every matching section with its seat count; the cards
  // and the page are worked out from it (a term has at most a few hundred).
  const [rows] = await pool.query(
    `SELECT s.id, s.name, s.year_level AS yearLevel, s.capacity, s.is_active AS isActive,
            p.id AS programId, p.code AS programCode, p.name AS programName,
            d.code AS departmentCode,
            (SELECT COUNT(*) FROM student_enrollments e
              WHERE e.section_id = s.id AND e.status IN ${SEATED}) AS assigned
       FROM sections s
       JOIN programs p ON p.id = s.program_id
       JOIN departments d ON d.id = p.department_id
      WHERE ${whereSql}
      ORDER BY s.is_active DESC, d.id, p.id, s.year_level, s.name`,
    params
  );

  // Seats taken by irregular students in the section's classes count too (revision 7B).
  const extra = await irregularSeatsBySection(pool, rows.map((r) => r.id));
  const sections = rows.map((r) => ({
    ...r, isActive: Number(r.isActive) === 1, assigned: Number(r.assigned) + (extra.get(r.id) || 0),
  }));
  const active = sections.filter((s) => s.isActive);
  const stats = {
    activeSections: active.length,
    programsCovered: new Set(active.map((s) => s.programId)).size,
    assignedStudents: active.reduce((sum, s) => sum + s.assigned, 0),
    availableSeats: active.reduce((sum, s) => sum + Math.max(0, s.capacity - s.assigned), 0),
    atCapacity: active.filter((s) => s.assigned >= s.capacity).length,
  };

  const total = sections.length;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);
  return {
    term,
    stats,
    sections: sections.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    total,
    page: safePage,
    pageCount,
    pageSize: PAGE_SIZE,
  };
}

function emptyStats() {
  return { activeSections: 0, programsCovered: 0, assignedStudents: 0, availableSeats: 0, atCapacity: 0 };
}

/** Loads one section with everything the dialogs need. */
async function getSection(sectionId, db = pool, lock = false) {
  const [[section]] = await db.query(
    `SELECT s.id, s.term_id AS termId, s.program_id AS programId, s.year_level AS yearLevel,
            s.name, s.capacity, s.is_active AS isActive,
            p.code AS programCode, p.name AS programName, d.code AS departmentCode,
            t.academic_year, t.semester
       FROM sections s
       JOIN programs p ON p.id = s.program_id
       JOIN departments d ON d.id = p.department_id
       JOIN academic_terms t ON t.id = s.term_id
      WHERE s.id = ? ${lock ? 'FOR UPDATE' : ''}`,
    [sectionId]
  );
  if (!section) throw new AppError(404, 'Section not found.');
  section.isActive = Number(section.isActive) === 1;
  section.termLabel = termLabel(section);
  delete section.academic_year;
  delete section.semester;

  const [students] = await db.query(
    `SELECT e.id AS enrollmentId, st.student_number AS studentNumber,
            CONCAT(st.first_name, ' ', st.last_name) AS name, e.status
       FROM student_enrollments e JOIN students st ON st.id = e.student_id
      WHERE e.section_id = ? AND e.status IN ${SEATED}
      ORDER BY st.last_name, st.first_name`,
    [sectionId]
  );
  section.students = students;
    // Irregular students in the section's classes share its seats (revision 7B).
  const extra = await irregularSeatsBySection(db, [section.id]);
  section.irregularSeats = extra.get(section.id) || 0;
  section.assigned = students.length + section.irregularSeats;
  return section;
}

/** Throws 409 with a field message if the name is used in this term. */
async function assertNameFree(conn, termId, name, exceptId = 0) {
  const [[taken]] = await conn.query(
    'SELECT id FROM sections WHERE term_id = ? AND name = ? AND id <> ?',
    [termId, name, exceptId]
  );
  if (taken) {
    throw new AppError(409, 'A section with this name already exists in this term.', {
      name: 'This name is already used in this term.',
    });
  }
}

/** Admin action: "Create section". */
async function createSection({ termId, programId, yearLevel, name, capacity }, adminUserId, req) {
  const cleanName = String(name).trim().replace(/\s+/g, ' ');
  return withTransaction(async (conn) => {
    const [[term]] = await conn.query('SELECT id FROM academic_terms WHERE id = ?', [termId]);
    if (!term) throw new AppError(400, 'Choose an academic term.', { termId: 'Choose an academic term.' });
    const [[program]] = await conn.query('SELECT id, code FROM programs WHERE id = ? AND is_active = 1', [programId]);
    if (!program) throw new AppError(400, 'Choose a program that is open.', { programId: 'Choose a program that is open.' });

    await assertNameFree(conn, termId, cleanName);
    const [result] = await conn.query(
      `INSERT INTO sections (term_id, program_id, year_level, name, capacity, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [termId, programId, yearLevel, cleanName, capacity, adminUserId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'section.created', entityType: 'section', entityId: result.insertId,
        summary: `Created section ${cleanName} (capacity ${capacity})`, req,
      },
      conn
    );
    return { id: result.insertId };
  });
}

/** Admin action: rename, change capacity, or open/close a section. */
async function updateSection(sectionId, { name, capacity, isActive }, adminUserId, req) {
  return withTransaction(async (conn) => {
    const section = await getSection(sectionId, conn, true);
    const cleanName = String(name).trim().replace(/\s+/g, ' ');
    const active = isActive ? 1 : 0;
    const log = [];
    const rows = []; // before → after, for the Activity log

    if (cleanName !== section.name) {
      await assertNameFree(conn, section.termId, cleanName, sectionId);
      log.push(`renamed to ${cleanName}`);
      rows.push({ label: 'Section name', before: section.name, after: cleanName });
    }
    if (capacity < section.assigned) {
      throw new AppError(409, 'Capacity cannot be lower than the students already in this section.', {
        capacity: `${section.assigned} students are already assigned.`,
      });
    }
    if (capacity !== section.capacity) {
      log.push(`capacity ${section.capacity} → ${capacity}`);
      rows.push({ label: 'Capacity', before: String(section.capacity), after: String(capacity) });
    }
    if (!active && section.isActive) {
      if (section.assigned > 0) {
        throw new AppError(409, 'A section with students cannot be closed. Move the students first.');
      }
      log.push('closed');
    }
    if (Boolean(active) !== Boolean(section.isActive)) {
      rows.push({ label: 'Open for assignments', before: section.isActive ? 'Yes' : 'No', after: active ? 'Yes' : 'No' });
    }

    if (!log.length) return { changed: false };
    await conn.query(
      'UPDATE sections SET name = ?, capacity = ?, is_active = ? WHERE id = ?',
      [cleanName, capacity, active, sectionId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'section.updated', entityType: 'section', entityId: sectionId,
        summary: `Updated section ${section.name}: ${log.join(', ')}`.slice(0, 255),
        details: { changes: rows }, req,
      },
      conn
    );
    return { changed: true };
  });
}

/** Approved students who match this section and have no section yet. */
async function listEligibleStudents(sectionId) {
  const section = await getSection(sectionId);
  const [rows] = await pool.query(
    `SELECT e.id AS enrollmentId, st.student_number AS studentNumber,
            CONCAT(st.first_name, IFNULL(CONCAT(' ', st.middle_name), ''), ' ', st.last_name) AS name
       FROM student_enrollments e JOIN students st ON st.id = e.student_id
      WHERE e.term_id = ? AND e.program_id = ? AND e.year_level = ?
        AND e.status = 'approved' AND e.section_id IS NULL
      ORDER BY st.last_name, st.first_name`,
    [section.termId, section.programId, section.yearLevel]
  );
  return { section, students: rows };
}

/** Admin action: "Confirm assignment". */
async function assignStudent(sectionId, enrollmentId, adminUserId, req) {
  const result = await withTransaction(async (conn) => {
    // Locking the section makes two admins assigning at once take turns,
    // so the last free seat can only be given away once.
    const section = await getSection(sectionId, conn, true);
    if (!section.isActive) throw new AppError(409, 'This section is closed.');
    if (section.assigned >= section.capacity) {
      throw new AppError(409, 'This section is full. Choose another section or raise its capacity.');
    }

    const [[enrollment]] = await conn.query(
      `SELECT e.id, e.term_id, e.program_id, e.year_level, e.status, e.section_id,
              st.user_id, st.student_number, CONCAT(st.first_name, ' ', st.last_name) AS name
         FROM student_enrollments e JOIN students st ON st.id = e.student_id
        WHERE e.id = ? FOR UPDATE`,
      [enrollmentId]
    );
    if (!enrollment) throw new AppError(404, 'Enrollment not found.');
    if (enrollment.status !== 'approved' || enrollment.section_id) {
      throw new AppError(409, 'This student is not waiting for a section.');
    }
    if (enrollment.term_id !== section.termId || enrollment.program_id !== section.programId
        || enrollment.year_level !== section.yearLevel) {
      throw new AppError(409, 'This student’s term, program or year level does not match the section.');
    }

    await conn.query(
      `UPDATE student_enrollments
          SET section_id = ?, status = 'enrolled', section_assigned_by = ?, section_assigned_at = NOW()
        WHERE id = ?`,
            [sectionId, adminUserId, enrollmentId]
    );
    // Register the student in every subject (class) of the section.
    const [registered] = await conn.query(
      `INSERT IGNORE INTO enrollment_subjects (enrollment_id, class_id)
       SELECT ?, c.id FROM classes c WHERE c.section_id = ? AND c.is_active = 1`,
      [enrollmentId, sectionId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'section.student_assigned', entityType: 'section', entityId: sectionId,
        summary: `Assigned ${enrollment.name} (${enrollment.student_number}) to ${section.name}`, req,
      },
      conn
    );
    await notify(
      {
        userId: enrollment.user_id,
        type: 'section_assigned',
        title: 'You are officially enrolled',
        body: `You were assigned to section ${section.name} for ${section.termLabel}.`,
        linkUrl: '/pages/student/dashboard.html',
      },
      conn
    );
        return {
      sectionName: section.name,
      studentName: enrollment.name,
      subjectsRegistered: registered.affectedRows,
      seatsLeft: section.capacity - section.assigned - 1,
    };
  });
  return result;
}

module.exports = {
  listTerms,
  listPrograms,
  listSections,
  getSection,
  createSection,
  updateSection,
  listEligibleStudents,
  assignStudent,
};