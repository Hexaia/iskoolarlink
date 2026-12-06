// backend/services/sectionAssignService.js
// Faster student assignment (revision 4):
//   assignMany        seat several ticked students in one section
//   distributionPlan  preview: how the waiting students of one program and
//                     year level would be spread over its open sections
//   distribute        does what the preview showed, in one step
//
// The rules are the same as "Confirm assignment" for one student:
//   - only approved students with no section yet, whose term, program and
//     year level match the section
//   - never more students than the section's capacity; closed sections
//     are skipped
//   - each student becomes "enrolled", is registered in every subject of
//     the section, gets the "You are officially enrolled" notification,
//     and gets an Audit Log entry

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { notify } = require('./notificationService');
const { getSection } = require('./sectionService');
const { termLabel } = require('./portalService');
const { irregularSeatsBySection } = require('./irregularService');

const SEATED = "('approved', 'enrolled')";
const MAX_AT_ONCE = 500;

/** Seats one student. The caller has checked the section and the seat. */
async function seat(conn, section, enrollment, adminUserId, req) {
  await conn.query(
    `UPDATE student_enrollments
        SET section_id = ?, status = 'enrolled', section_assigned_by = ?, section_assigned_at = NOW()
      WHERE id = ?`,
    [section.id, adminUserId, enrollment.id]
  );
  await conn.query(
    `INSERT IGNORE INTO enrollment_subjects (enrollment_id, class_id)
     SELECT ?, c.id FROM classes c WHERE c.section_id = ? AND c.is_active = 1`,
    [enrollment.id, section.id]
  );
  await logAudit({
    actorUserId: adminUserId, action: 'section.student_assigned', entityType: 'section', entityId: section.id,
    summary: `Assigned ${enrollment.name} (${enrollment.student_number}) to ${section.name}`, req,
  }, conn);
  await notify({
    userId: enrollment.user_id,
    type: 'section_assigned',
    title: 'You are officially enrolled',
    body: `You were assigned to section ${section.name} for ${section.termLabel}.`,
    linkUrl: '/pages/student/dashboard.html',
  }, conn);
}

/** Approved students waiting for a section of this term, program and year. */
async function waitingStudents(db, { termId, programId, yearLevel }, lock = false) {
  const [rows] = await db.query(
    `SELECT e.id, st.user_id, st.student_number, st.last_name, st.first_name,
            CONCAT(st.first_name, ' ', st.last_name) AS name
       FROM student_enrollments e JOIN students st ON st.id = e.student_id
      WHERE e.term_id = ? AND e.program_id = ? AND e.year_level = ?
        AND e.status = 'approved' AND e.section_id IS NULL
      ORDER BY st.last_name, st.first_name, st.student_number
      ${lock ? 'FOR UPDATE' : ''}`,
    [termId, programId, yearLevel]
  );
  return rows;
}

// ------------------------------------------------------------ tick several
/** Seats the ticked students in one section. */
async function assignMany(sectionId, enrollmentIds, adminUserId, req) {
  const ids = [...new Set((enrollmentIds || []).map(Number))].filter((n) => n > 0);
  if (!ids.length) throw new AppError(400, 'Tick at least one student.');
  if (ids.length > MAX_AT_ONCE) throw new AppError(400, `Assign at most ${MAX_AT_ONCE} students at a time.`);

  return withTransaction(async (conn) => {
    const section = await getSection(sectionId, conn, true);
    if (!section.isActive) throw new AppError(409, 'This section is closed.');
    const free = section.capacity - section.assigned;
    if (ids.length > free) {
      throw new AppError(409, `Only ${free} seat${free === 1 ? ' is' : 's are'} free in ${section.name}. Tick fewer students or raise its capacity.`);
    }

    const waiting = await waitingStudents(conn, section, true);
    const byId = new Map(waiting.map((w) => [w.id, w]));
    const notReady = ids.filter((id) => !byId.has(id));
    if (notReady.length) {
      throw new AppError(409, `${notReady.length} of the ticked students ${notReady.length === 1 ? 'is' : 'are'} no longer waiting for this section (already placed, or not matching). Reopen the section and try again.`);
    }
    for (const id of ids) await seat(conn, section, byId.get(id), adminUserId, req);
    return { sectionName: section.name, assigned: ids.length, seatsLeft: free - ids.length };
  });
}

// ------------------------------------------------------------ distribute
/** Works out who goes where. Saves nothing. */
async function work(db, { termId, programId, yearLevel, mode }, lock = false) {
  const [[term]] = await db.query('SELECT id, academic_year, semester FROM academic_terms WHERE id = ?', [termId]);
  if (!term) throw new AppError(400, 'Choose an academic term.', { termId: 'Choose an academic term.' });
  const [[program]] = await db.query('SELECT id, code FROM programs WHERE id = ?', [programId]);
  if (!program) throw new AppError(400, 'Choose a program.', { programId: 'Choose a program.' });

  const [rows] = await db.query(
    `SELECT s.id, s.name, s.capacity,
            (SELECT COUNT(*) FROM student_enrollments e WHERE e.section_id = s.id AND e.status IN ${SEATED}) AS assigned
       FROM sections s
      WHERE s.term_id = ? AND s.program_id = ? AND s.year_level = ? AND s.is_active = 1
      ORDER BY s.name
      ${lock ? 'FOR UPDATE' : ''}`,
    [termId, programId, yearLevel]
  );
    // Irregular students in a section's classes share its seats (revision 7B).
  const extra = await irregularSeatsBySection(db, rows.map((s) => s.id));
  const sections = rows.map((s) => ({
    id: s.id, name: s.name, capacity: s.capacity, assigned: Number(s.assigned) + (extra.get(s.id) || 0), gets: [],
  }));
  const waiting = await waitingStudents(db, { termId, programId, yearLevel }, lock);

  // First decide HOW MANY each section gets, then hand out students in
  // alphabetical order, so each section receives one A-to-Z block.
  //   even: each seat goes to the section with the fewest students
  //   fill: fill the first section (by name) before the next
  const counts = sections.map(() => 0);
  let placed = 0;
  while (placed < waiting.length) {
    let pick = -1;
    sections.forEach((s, i) => {
      if (s.assigned + counts[i] >= s.capacity) return;
      if (pick === -1) { pick = i; return; }
      if (mode !== 'fill' && s.assigned + counts[i] < sections[pick].assigned + counts[pick]) pick = i;
    });
    if (pick === -1) break; // no seats left
    counts[pick] += 1;
    placed += 1;
  }
  let next = 0;
  sections.forEach((s, i) => {
    s.gets = waiting.slice(next, next + counts[i]);
    next += counts[i];
  });
  const unplaced = waiting.slice(next);

  const label = `${program.code} · year ${yearLevel} · ${termLabel(term)}`;
  return { label, termLabel: termLabel(term), sections, waiting: waiting.length, unplaced };
}

const publicStudent = (s) => ({ enrollmentId: s.id, name: s.name, studentNumber: s.student_number, lastName: s.last_name });

/** Preview for the dialog. */
async function distributionPlan(input) {
  const p = await work(pool, input);
  return {
    label: p.label,
    waiting: p.waiting,
    sections: p.sections.map((s) => ({
      id: s.id, name: s.name, capacity: s.capacity, assigned: s.assigned, gets: s.gets.map(publicStudent),
    })),
    unplaced: p.unplaced.map(publicStudent),
  };
}

/** Seats everyone the plan places. */
async function distribute(input, adminUserId, req) {
  return withTransaction(async (conn) => {
    const p = await work(conn, input, true);
    const placed = p.sections.reduce((n, s) => n + s.gets.length, 0);
    if (!placed) {
      throw new AppError(409, p.waiting
        ? 'No seats are free in the open sections. Raise a capacity or create another section first.'
        : 'No approved students are waiting for these sections.');
    }
    const result = [];
    for (const s of p.sections) {
      if (!s.gets.length) continue;
      const section = { id: s.id, name: s.name, termLabel: p.termLabel };
      for (const student of s.gets) await seat(conn, section, student, adminUserId, req);
      result.push({ name: s.name, assigned: s.gets.length });
    }
    return { sections: result, assigned: placed, unplaced: p.unplaced.length };
  });
}

module.exports = { MAX_AT_ONCE, assignMany, distributionPlan, distribute };