// backend/services/gradeService.js
// Grade encoding (administrator):
//   1. Encode the final grade itself (1.00, 1.25 ... 5.00) or INC / DRP for
//      each student in a class (revision 10: no percentage conversion).
//      Only the grades listed in the ACTIVE CvSU grade table are accepted.
//      Grades encoded before revision 10 keep their old percentage.
//   2. Drafts can be changed freely; students never see them.
//   3. "Release" makes every draft of the class official and notifies the
//      students. Released grades are read-only...
//   4. ...except through a correction, which needs a reason. Every change
//      is kept in grade_change_log and the audit log.
// The GWA (general weighted average) uses released numerical grades only:
// sum(grade x units) / sum(units). INC and DRP never count.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { termLabel, getCurrentTerm } = require('./portalService');
const { notify } = require('./notificationService');

// ---------------- the grading scale ----------------

/** The active transmutation table and the special statuses. */
async function getScale(db = pool) {
  const [[scale]] = await db.query('SELECT id, name FROM grade_scales WHERE is_active = 1 LIMIT 1');
  if (!scale) throw new AppError(500, 'No active grading scale. Re-run seed.sql.');
  const [ranges] = await db.query(
    `SELECT min_percentage AS minPercentage, max_percentage AS maxPercentage, numerical_grade AS grade
       FROM grade_transmutation_ranges WHERE scale_id = ? ORDER BY min_percentage DESC`,
    [scale.id]
  );
  const [specials] = await db.query('SELECT code, label, description FROM grade_special_statuses ORDER BY code');
  return {
    id: scale.id,
    name: scale.name,
    ranges: ranges.map((r) => ({
      minPercentage: Number(r.minPercentage), maxPercentage: Number(r.maxPercentage), grade: Number(r.grade),
    })),
    // The grades that may be encoded, lowest (best) first: 1, 1.25 ... 5.
    grades: [...new Set(ranges.map((r) => Number(r.grade)))].sort((a, b) => a - b),
    specials,
  };
}

/** Percentage -> numerical grade, using the rule described at the top. */
function transmute(percentage, ranges) {
  const band = ranges.find((r) => percentage >= r.minPercentage); // ranges are sorted high -> low
  if (!band) throw new AppError(400, `No grade band covers ${percentage}%.`);
  return band.grade;
}

/**
 * A typed grade -> its number, if it is one of the scale's grades.
 * Accepts "1.25", "1.5", "2" (any of them as text or number).
 * Throws a 400 error naming the valid grades otherwise.
 */
function checkGrade(value, scale, field = 'grade') {
  const text = String(value).trim();
  const number = /^\d(\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
  if (!scale.grades.includes(number)) {
    const list = scale.grades.map((g) => g.toFixed(2)).join(', ');
    throw new AppError(400, `${text} is not a valid grade. Use ${list}, INC or DRP.`, { [field]: 'Not a valid grade.' });
  }
  return number;
}

/** "Passed" / "Failed" / the special status label, for display. */
function remarkFor(grade) {
  if (grade.specialStatus) return grade.specialStatus === 'INC' ? 'Incomplete' : 'Dropped';
  if (grade.numericalGrade === null || grade.numericalGrade === undefined) return '';
  const value = Number(grade.numericalGrade);
  if (value <= 3) return 'Passed';
  if (value === 4) return 'Incomplete'; // CvSU: 4.00 = INC
  return 'Failed';
}

// ---------------- class list ----------------

/** Terms that have sections, newest first (for the term filter). */
async function listGradeTerms() {
  const [rows] = await pool.query(
    `SELECT DISTINCT t.id, t.academic_year, t.semester, t.is_current
       FROM academic_terms t JOIN sections s ON s.term_id = t.id
      ORDER BY t.academic_year DESC, FIELD(t.semester, 'midyear', 'second', 'first')`
  );
  return rows.map((t) => ({ id: t.id, label: termLabel(t), isCurrent: Number(t.is_current) === 1 }));
}

/**
 * Every class of a term with its grading progress.
 * Counts only students whose subject registration is active.
 */
async function listClasses({ termId } = {}) {
  let term = null;
  if (termId) {
    const [[row]] = await pool.query('SELECT id, academic_year, semester FROM academic_terms WHERE id = ?', [termId]);
    if (!row) throw new AppError(404, 'Academic term not found.');
    term = { id: row.id, label: termLabel(row) };
  } else {
    const current = await getCurrentTerm();
    term = current ? { id: current.id, label: current.label } : null;
  }
  if (!term) return { term: null, terms: await listGradeTerms(), classes: [] };

  const [classes] = await pool.query(
    `SELECT c.id, sec.id AS sectionId, sec.name AS sectionName, p.code AS programCode,
            sub.code AS subjectCode, sub.title AS subjectTitle, sub.units,
            COUNT(es.id) AS students,
            COUNT(g.id) AS encoded,
            COALESCE(SUM(g.release_status = 'released'), 0) AS released
       FROM classes c
       JOIN sections sec ON sec.id = c.section_id
       JOIN programs p ON p.id = sec.program_id
       JOIN subjects sub ON sub.id = c.subject_id
       LEFT JOIN enrollment_subjects es ON es.class_id = c.id AND es.status = 'registered'
       LEFT JOIN grades g ON g.enrollment_subject_id = es.id
      WHERE sec.term_id = ? AND c.is_active = 1
      GROUP BY c.id
      ORDER BY sec.name, sub.code`,
    [term.id]
  );
  return {
    term,
    terms: await listGradeTerms(),
    classes: classes.map((c) => {
      const students = Number(c.students);
      const encoded = Number(c.encoded);
      const released = Number(c.released);
      let status = 'not_started';
      if (students > 0 && released === students) status = 'released';
      else if (released > 0) status = 'partly_released';
      else if (encoded > 0) status = 'draft';
      return { ...c, units: Number(c.units), students, encoded, released, status };
    }),
  };
}

// ---------------- one class ----------------

/** Class details, every registered student with their grade, and releases. */
async function getClass(classId) {
  const [[cls]] = await pool.query(
    `SELECT c.id, sec.id AS sectionId, sec.name AS sectionName, sec.term_id AS termId,
            t.academic_year, t.semester, p.code AS programCode,
            sub.id AS subjectId, sub.code AS subjectCode, sub.title AS subjectTitle, sub.units
       FROM classes c
       JOIN sections sec ON sec.id = c.section_id
       JOIN academic_terms t ON t.id = sec.term_id
       JOIN programs p ON p.id = sec.program_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE c.id = ?`,
    [classId]
  );
  if (!cls) throw new AppError(404, 'Class not found.');

  const [students] = await pool.query(
    `SELECT es.id AS enrollmentSubjectId, st.id AS studentId, st.student_number AS studentNumber,
            st.first_name AS firstName, st.middle_name AS middleName, st.last_name AS lastName,
            g.id AS gradeId, g.percentage, g.numerical_grade AS numericalGrade,
            g.special_status AS specialStatus, g.release_status AS releaseStatus,
            g.released_at AS releasedAt, g.updated_at AS updatedAt
       FROM enrollment_subjects es
       JOIN student_enrollments se ON se.id = es.enrollment_id
       JOIN students st ON st.id = se.student_id
       LEFT JOIN grades g ON g.enrollment_subject_id = es.id
      WHERE es.class_id = ? AND es.status = 'registered'
      ORDER BY st.last_name, st.first_name, st.id`,
    [classId]
  );

  const [releases] = await pool.query(
    `SELECT r.id, r.grade_count AS gradeCount, r.released_at AS releasedAt, u.display_name AS releasedByName
       FROM grade_releases r JOIN users u ON u.id = r.released_by
      WHERE r.class_id = ? ORDER BY r.released_at DESC`,
    [classId]
  );

  const rows = students.map((s) => {
    const grade = {
      percentage: s.percentage === null ? null : Number(s.percentage),
      numericalGrade: s.numericalGrade === null ? null : Number(s.numericalGrade),
      specialStatus: s.specialStatus,
    };
    return {
      ...s,
      ...grade,
      remark: s.gradeId ? remarkFor(grade) : '',
    };
  });

  return {
    class: {
      id: cls.id,
      sectionId: cls.sectionId,
      sectionName: cls.sectionName,
      programCode: cls.programCode,
      subjectCode: cls.subjectCode,
      subjectTitle: cls.subjectTitle,
      units: Number(cls.units),
      termId: cls.termId,
      termLabel: termLabel(cls),
    },
    students: rows,
    counts: {
      students: rows.length,
      encoded: rows.filter((r) => r.gradeId).length,
      drafts: rows.filter((r) => r.releaseStatus === 'draft').length,
      released: rows.filter((r) => r.releaseStatus === 'released').length,
    },
    releases,
    scale: await getScale(),
  };
}

/** Loads one registered student row of a class, locked for the change. */
async function lockEntry(conn, classId, enrollmentSubjectId) {
  const [[row]] = await conn.query(
    `SELECT es.id, es.class_id, se.student_id, c.subject_id, sec.term_id, sub.units
       FROM enrollment_subjects es
       JOIN student_enrollments se ON se.id = es.enrollment_id
       JOIN classes c ON c.id = es.class_id
       JOIN sections sec ON sec.id = c.section_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE es.id = ? AND es.status = 'registered'
      FOR UPDATE`,
    [enrollmentSubjectId]
  );
  if (!row || row.class_id !== classId) {
    throw new AppError(400, 'A student in the list is no longer registered in this class. Reload the page.');
  }
  return row;
}

/**
 * Saves draft grades. Each entry is { enrollmentSubjectId, grade, specialStatus }:
 *   - grade, one of the scale's grades (e.g. "1.25"), for an ordinary grade, or
 *   - specialStatus 'INC' / 'DRP', or
 *   - both empty to remove a draft.
 * Released grades are never changed here (use correctGrade).
 */
async function saveDrafts(classId, entries, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[cls]] = await conn.query('SELECT id FROM classes WHERE id = ? FOR UPDATE', [classId]);
    if (!cls) throw new AppError(404, 'Class not found.');
    const scale = await getScale(conn);

    let saved = 0;
    let removed = 0;
    const details = {};
    for (const [index, entry] of entries.entries()) {
      const row = await lockEntry(conn, classId, entry.enrollmentSubjectId);
      const [[existing]] = await conn.query(
        'SELECT id, percentage, numerical_grade, special_status, release_status FROM grades WHERE enrollment_subject_id = ? FOR UPDATE',
        [row.id]
      );
      const special = entry.specialStatus || null;
      const hasGrade = !special && entry.grade !== null && entry.grade !== undefined && entry.grade !== '';
      let numerical = null;
      if (hasGrade) {
        try {
          numerical = checkGrade(entry.grade, scale);
        } catch {
          details[`entries[${index}]`] = 'Not a valid grade.';
          continue;
        }
      }

      if (existing && existing.release_status === 'released') {
        // Only flag it if the admin actually tried to change it.
        const sameGrade = hasGrade && Number(existing.numerical_grade) === numerical && !existing.special_status;
        const sameSpecial = special && existing.special_status === special;
        if (!sameGrade && !sameSpecial) {
          details[`entries[${index}]`] = 'This grade is released. Use “Correct” to change it.';
        }
        continue;
      }

      if (!hasGrade && !special) {
        if (existing) {
          // A draft was never official, so it can be removed with its history.
          await conn.query('DELETE FROM grade_change_log WHERE grade_id = ?', [existing.id]);
          await conn.query('DELETE FROM grades WHERE id = ?', [existing.id]);
          removed += 1;
        }
        continue;
      }

      if (!existing) {
        const [result] = await conn.query(
          `INSERT INTO grades (enrollment_subject_id, student_id, subject_id, term_id, units, percentage,
                               numerical_grade, special_status, scale_id, encoded_by, last_updated_by)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
          [row.id, row.student_id, row.subject_id, row.term_id, row.units,
            numerical, special, scale.id, adminUserId, adminUserId]
        );
        await conn.query(
          `INSERT INTO grade_change_log (grade_id, action, new_numerical_grade, new_special_status, changed_by)
           VALUES (?, 'encoded', ?, ?, ?)`,
          [result.insertId, numerical, special, adminUserId]
        );
        saved += 1;
      } else {
        const oldGrade = existing.numerical_grade === null ? null : Number(existing.numerical_grade);
        const unchanged = oldGrade === numerical && (existing.special_status || null) === special;
        if (unchanged) continue;
        await conn.query(
          `UPDATE grades SET percentage = NULL, numerical_grade = ?, special_status = ?, scale_id = ?, last_updated_by = ?
            WHERE id = ?`,
          [numerical, special, scale.id, adminUserId, existing.id]
        );
        await conn.query(
          `INSERT INTO grade_change_log (grade_id, action, old_percentage, new_percentage, old_numerical_grade,
                                         new_numerical_grade, old_special_status, new_special_status, changed_by)
           VALUES (?, 'updated', ?, NULL, ?, ?, ?, ?, ?)`,
          [existing.id, existing.percentage, existing.numerical_grade, numerical,
            existing.special_status, special, adminUserId]
        );
        saved += 1;
      }
    }

    if (Object.values(details).includes('Not a valid grade.')) {
      const list = scale.grades.map((g) => g.toFixed(2)).join(', ');
      throw new AppError(400, `Some grades are not valid. Use ${list}, INC or DRP.`, details);
    }
    if (Object.keys(details).length) {
      throw new AppError(409, 'Some grades are already released and were not changed. Use “Correct” for those.', details);
    }
    if (saved || removed) {
      await logAudit(
        {
          actorUserId: adminUserId, action: 'grades.draft_saved', entityType: 'class', entityId: classId,
          summary: `Saved ${saved} draft grade${saved === 1 ? '' : 's'}${removed ? `, removed ${removed}` : ''}`,
          req,
        },
        conn
      );
    }
    return { saved, removed };
  });
}

/**
 * Makes every draft grade of the class official. Every registered student
 * must have a grade first (use INC when a grade is not ready).
 */
async function releaseClass(classId, adminUserId, req) {
  const result = await withTransaction(async (conn) => {
    const [[cls]] = await conn.query(
      `SELECT c.id, sec.term_id AS termId, sec.name AS sectionName, sub.code AS subjectCode, sub.title AS subjectTitle
         FROM classes c JOIN sections sec ON sec.id = c.section_id JOIN subjects sub ON sub.id = c.subject_id
        WHERE c.id = ? FOR UPDATE`,
      [classId]
    );
    if (!cls) throw new AppError(404, 'Class not found.');

    const [rows] = await conn.query(
      `SELECT es.id, se.student_id, st.user_id, g.id AS gradeId, g.release_status
         FROM enrollment_subjects es
         JOIN student_enrollments se ON se.id = es.enrollment_id
         JOIN students st ON st.id = se.student_id
         LEFT JOIN grades g ON g.enrollment_subject_id = es.id
        WHERE es.class_id = ? AND es.status = 'registered'
        FOR UPDATE`,
      [classId]
    );
    if (rows.length === 0) throw new AppError(409, 'No students are registered in this class.');
    const missing = rows.filter((r) => !r.gradeId).length;
    if (missing) {
      throw new AppError(409, `${missing} student${missing === 1 ? ' has' : 's have'} no grade yet. Encode a grade (or INC) for everyone before releasing.`);
    }
    const drafts = rows.filter((r) => r.release_status === 'draft');
    if (drafts.length === 0) throw new AppError(409, 'There are no draft grades to release.');

    const [release] = await conn.query(
      'INSERT INTO grade_releases (class_id, term_id, grade_count, released_by) VALUES (?, ?, ?, ?)',
      [classId, cls.termId, drafts.length, adminUserId]
    );
    const ids = drafts.map((d) => d.gradeId);
    await conn.query(
      `UPDATE grades SET release_status = 'released', release_id = ?, released_by = ?, released_at = NOW()
        WHERE id IN (?)`,
      [release.insertId, adminUserId, ids]
    );
    for (const id of ids) {
      await conn.query(
        "INSERT INTO grade_change_log (grade_id, action, changed_by) VALUES (?, 'released', ?)",
        [id, adminUserId]
      );
    }
    await logAudit(
      {
        actorUserId: adminUserId, action: 'grades.released', entityType: 'class', entityId: classId,
        summary: `Released ${drafts.length} grade${drafts.length === 1 ? '' : 's'} for ${cls.subjectCode} (${cls.sectionName})`,
        details: { releaseId: release.insertId },
        req,
      },
      conn
    );
    return { cls, drafts };
  });

  // Tell each student (outside the transaction: a notification problem
  // must never undo the release).
  for (const d of result.drafts) {
    try {
      await notify({
        userId: d.user_id,
        type: 'grades_released',
        title: `Grade released: ${result.cls.subjectCode}`,
        body: `Your final grade for ${result.cls.subjectCode} ${result.cls.subjectTitle} is now available.`,
        linkUrl: '/pages/student/grades.html',
      });
    } catch (error) {
      console.error('Could not notify a student about a released grade:', error.message);
    }
  }
  return { released: result.drafts.length };
}

/** Changes a RELEASED grade. A reason is required and kept forever. */
async function correctGrade(gradeId, { grade: typed, specialStatus, reason }, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[grade]] = await conn.query(
      `SELECT g.id, g.percentage, g.numerical_grade, g.special_status, g.release_status,
              st.user_id, sub.code AS subjectCode, sub.title AS subjectTitle, c.id AS classId
         FROM grades g
         JOIN students st ON st.id = g.student_id
         JOIN enrollment_subjects es ON es.id = g.enrollment_subject_id
         JOIN classes c ON c.id = es.class_id
         JOIN subjects sub ON sub.id = g.subject_id
        WHERE g.id = ? FOR UPDATE`,
      [gradeId]
    );
    if (!grade) throw new AppError(404, 'Grade not found.');
    if (grade.release_status !== 'released') {
      throw new AppError(409, 'This grade is still a draft. Change it in the grade sheet instead.');
    }

    const scale = await getScale(conn);
    const special = specialStatus || null;
    const numerical = special ? null : checkGrade(typed, scale);
    const oldGrade = grade.numerical_grade === null ? null : Number(grade.numerical_grade);
    const unchanged = (grade.special_status || null) === special && (special || oldGrade === numerical);
    if (unchanged) {
      throw new AppError(400, 'The corrected grade is the same as the current one.', {
        grade: 'Enter a different grade.',
      });
    }

    await conn.query(
      `UPDATE grades SET percentage = NULL, numerical_grade = ?, special_status = ?, scale_id = ?, last_updated_by = ?
        WHERE id = ?`,
      [numerical, special, scale.id, adminUserId, gradeId]
    );
    await conn.query(
      `INSERT INTO grade_change_log (grade_id, action, old_percentage, new_percentage, old_numerical_grade,
                                     new_numerical_grade, old_special_status, new_special_status, reason, changed_by)
       VALUES (?, 'corrected', ?, NULL, ?, ?, ?, ?, ?, ?)`,
      [gradeId, grade.percentage, grade.numerical_grade, numerical,
        grade.special_status, special, reason, adminUserId]
    );
    await logAudit(
      {
        actorUserId: adminUserId, action: 'grades.corrected', entityType: 'grade', entityId: gradeId,
        summary: `Corrected a released grade in ${grade.subjectCode}`,
        details: {
          classId: grade.classId,
          reason,
          changes: [{
            label: `${grade.subjectCode} final grade`,
            before: grade.special_status || (oldGrade === null ? '' : oldGrade.toFixed(2)),
            after: special || numerical.toFixed(2),
          }],
        },
        req,
      },
      conn
    );
    await notify(
      {
        userId: grade.user_id,
        type: 'grades_released',
        title: `Grade corrected: ${grade.subjectCode}`,
        body: `Your final grade for ${grade.subjectCode} ${grade.subjectTitle} was corrected by the registrar.`,
        linkUrl: '/pages/student/grades.html',
      },
      conn
    );
    return { numericalGrade: numerical, specialStatus: special };
  });
}

/** Every change to one grade, newest first (for the history dialog). */
async function getGradeHistory(gradeId) {
  const [rows] = await pool.query(
    `SELECT l.action, l.old_percentage AS oldPercentage, l.new_percentage AS newPercentage,
            l.old_numerical_grade AS oldGrade, l.new_numerical_grade AS newGrade,
            l.old_special_status AS oldSpecial, l.new_special_status AS newSpecial,
            l.reason, l.changed_at AS changedAt, u.display_name AS changedByName
       FROM grade_change_log l JOIN users u ON u.id = l.changed_by
      WHERE l.grade_id = ?
      ORDER BY l.changed_at DESC, l.id DESC`,
    [gradeId]
  );
  if (rows.length === 0) {
    const [[exists]] = await pool.query('SELECT id FROM grades WHERE id = ?', [gradeId]);
    if (!exists) throw new AppError(404, 'Grade not found.');
  }
  return rows;
}

/**
 * GWA for one student and term, from RELEASED numerical grades only.
 * INC, DRP and 4.00 (CvSU: incomplete) are left out.
 * Returns null when there is nothing to average yet.
 */
async function computeGwa(studentId, termId, db = pool) {
  const [[row]] = await db.query(
    `SELECT SUM(numerical_grade * units) AS weighted, SUM(units) AS units
       FROM grades
      WHERE student_id = ? AND term_id = ? AND release_status = 'released'
        AND numerical_grade IS NOT NULL AND numerical_grade <> 4.00`, // 4.00 = INC, not averaged
    [studentId, termId]
  );
  const units = Number(row.units || 0);
  if (!units) return null;
  return { gwa: Number(row.weighted) / units, units };
}

module.exports = {
  getScale, transmute, checkGrade, remarkFor, listClasses, getClass, saveDrafts, releaseClass,
  correctGrade, getGradeHistory, computeGwa,
};