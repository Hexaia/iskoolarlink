// backend/services/reviewService.js
// Enrollment Management (A03, A12) and Document Verification (A05,
// DOCREVIEW): the registrar's side of an enrollment application.
//
// Application statuses and who moves them:
//   draft ──(student submits)──> pending ──(admin opens it)──> under_review
//   under_review ──> approved        (every required file verified)
//   under_review ──> for_compliance  (notes required) ──(student fixes, resubmits)──> pending
//   under_review ──> rejected        (reason required, visible to the student)
// Every change is saved in application_status_history and the audit log,
// and the student gets a notification.
//
// Approving copies the checked details into the student's record, makes the
// applicant a "student", and creates the enrollment that a section can then
// be assigned to (Classes and sections → Assign).

const fs = require('fs');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const fileStorage = require('../utils/fileStorage');
const { notify } = require('./notificationService');
const { getCurrentTerm, termLabel } = require('./portalService');
const { isRequired } = require('./applicationService');
const { nextStudentNumber } = require('../utils/idGenerator');
const { sendMail } = require('./mailService');
const irregularService = require('./irregularService');

const PAGE_SIZE = 10;
const REVIEWABLE = ['pending', 'under_review'];
const STATUS_WORD = {
  pending: 'Pending', under_review: 'Under review', for_compliance: 'For compliance',
  approved: 'Approved', rejected: 'Rejected',
};

const likeOf = (search) => `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The term to look at: the one asked for, or the current one. */
async function resolveTerm(termId) {
  if (termId) {
    const [[t]] = await pool.query('SELECT id, academic_year, semester FROM academic_terms WHERE id = ?', [termId]);
    if (!t) throw new AppError(404, 'Academic term not found.');
    return { id: t.id, label: termLabel(t) };
  }
  return getCurrentTerm();
}

// ======================= APPLICATION QUEUE (A03) =======================

/**
 * @param filters { termId?, status?, departmentId?, search?, page? }
 */
async function listApplications({ termId, status, departmentId, search = '', page = 1 } = {}) {
  const term = await resolveTerm(termId);
  if (!term) return { term: null, stats: {}, tabs: {}, applications: [], total: 0, page: 1, pageCount: 1, pageSize: PAGE_SIZE };

  // Cards and tab counts: every submitted application of the term.
  const [[counts]] = await pool.query(
    `SELECT COUNT(*) AS all_apps,
            SUM(status = 'pending') AS pending, SUM(status = 'under_review') AS under_review,
            SUM(status = 'for_compliance') AS for_compliance, SUM(status = 'approved') AS approved,
            SUM(status = 'rejected') AS rejected
       FROM enrollment_applications WHERE term_id = ? AND status <> 'draft'`,
    [term.id]
  );
  const n = (v) => Number(v) || 0;
  const tabs = {
    all: n(counts.all_apps), pending: n(counts.pending), under_review: n(counts.under_review),
    for_compliance: n(counts.for_compliance), approved: n(counts.approved), rejected: n(counts.rejected),
  };
  const stats = {
    applications: tabs.all,
    awaitingReview: tabs.pending + tabs.under_review,
    forCompliance: tabs.for_compliance,
    approved: tabs.approved,
    approvedPercent: tabs.all ? Math.round((tabs.approved / tabs.all) * 1000) / 10 : 0,
  };

  const where = ["a.term_id = ?", "a.status <> 'draft'"];
  const params = [term.id];
  if (status) { where.push('a.status = ?'); params.push(status); }
  if (departmentId) { where.push('det.department_id = ?'); params.push(departmentId); }
  if (search) {
    where.push(`(a.reference_no LIKE ? OR s.student_number LIKE ? OR CONCAT(s.first_name, ' ', s.last_name) LIKE ?)`);
    params.push(likeOf(search), likeOf(search), likeOf(search));
  }
  const whereSql = where.join(' AND ');
  const from = `FROM enrollment_applications a
                JOIN students s ON s.id = a.student_id
                LEFT JOIN enrollment_application_details det ON det.application_id = a.id
                LEFT JOIN departments d ON d.id = det.department_id`;

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${from} WHERE ${whereSql}`, params);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);
  // Oldest waiting first, so nobody is forgotten at the bottom.
  const [rows] = await pool.query(
    `SELECT a.id, a.reference_no AS referenceNo, a.status, a.submitted_at AS submittedAt,
            s.student_number AS studentNumber, CONCAT(s.first_name, ' ', s.last_name) AS studentName,
            d.code AS departmentCode
       ${from}
      WHERE ${whereSql}
      ORDER BY FIELD(a.status, 'pending', 'under_review', 'for_compliance', 'approved', 'rejected'), a.submitted_at
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (safePage - 1) * PAGE_SIZE]
  );
  return { term, stats, tabs, applications: rows, total, page: safePage, pageCount, pageSize: PAGE_SIZE };
}

// ======================= ONE APPLICATION (A12) =======================

async function loadDocuments(db, applicationId) {
  const [rows] = await db.query(
    `SELECT d.id, d.requirement_id AS requirementId, d.original_name AS originalName, d.mime_type AS mimeType,
            d.size_bytes AS sizeBytes, d.status, d.uploaded_at AS uploadedAt,
            (SELECT r.remarks FROM document_reviews r WHERE r.document_id = d.id ORDER BY r.id DESC LIMIT 1) AS remarks
       FROM enrollment_documents d
      WHERE d.application_id = ? AND d.is_current = 1`,
    [applicationId]
  );
  return rows;
}

/** Everything the Review page shows. */
async function getApplication(applicationId) {
  const [[app]] = await pool.query(
    `SELECT a.id, a.reference_no AS referenceNo, a.status, a.submitted_at AS submittedAt, a.decided_at AS decidedAt,
            a.compliance_notes AS complianceNotes, a.decision_reason AS decisionReason,
            a.student_id AS studentId, s.student_number AS studentNumber, s.user_id AS userId,
                        s.is_irregular AS irregular,
            reviewer.display_name AS reviewerName, t.id AS termId, t.academic_year, t.semester
       FROM enrollment_applications a
       JOIN students s ON s.id = a.student_id
       JOIN academic_terms t ON t.id = a.term_id
       LEFT JOIN users reviewer ON reviewer.id = a.assigned_admin_id
      WHERE a.id = ? AND a.status <> 'draft'`,
    [applicationId]
  );
  if (!app) throw new AppError(404, 'Application not found.');
  app.irregular = Number(app.irregular) === 1;
  app.termLabel = termLabel(app);
  app.academicYear = app.academic_year;
  app.semesterLabel = app.termLabel.split(' · ')[1];
  delete app.academic_year;
  delete app.semester;

  const [[details]] = await pool.query(
    `SELECT det.first_name AS firstName, det.middle_name AS middleName, det.last_name AS lastName,
            DATE_FORMAT(det.birth_date, '%Y-%m-%d') AS birthDate, det.gender, det.contact_number AS contactNumber,
            det.email, det.home_address AS homeAddress, det.emergency_contact_name AS emergencyName,
            det.emergency_contact_relationship AS emergencyRelationship, det.emergency_contact_number AS emergencyNumber,
            det.year_level AS yearLevel, det.student_type AS studentType,
            d.code AS departmentCode, d.name AS departmentName, p.id AS programId, p.name AS programName,
            p.is_active AS programOpen
       FROM enrollment_application_details det
       LEFT JOIN departments d ON d.id = det.department_id
       LEFT JOIN programs p ON p.id = det.program_id
      WHERE det.application_id = ?`,
    [applicationId]
  );
  details.programOpen = Number(details.programOpen) === 1;

  const [requirements] = await pool.query(
    `SELECT id, code, name, requirement_rule AS rule FROM document_requirements WHERE is_active = 1 ORDER BY sort_order, id`
  );
  const documents = await loadDocuments(pool, applicationId);
  const [history] = await pool.query(
    `SELECT h.from_status AS fromStatus, h.to_status AS toStatus, h.remarks, h.changed_at AS changedAt,
            u.display_name AS changedBy
       FROM application_status_history h JOIN users u ON u.id = h.changed_by
      WHERE h.application_id = ? ORDER BY h.id DESC`,
    [applicationId]
  );

    // Irregular students: the classes they chose, checked again now (revision 7B).
  let classChoices = null;
  if (app.irregular) {
    const ids = await irregularService.choiceIds(pool, app.id);
    classChoices = await irregularService.checkChoices(pool, ids, app.termId);
    if (!ids.length) classChoices.problems.unshift('The student has not chosen any classes.');
  }
  const required = requirements.filter((r) => isRequired(r, details.studentType));
  const unverified = required.filter((r) => {
    const doc = documents.find((d) => d.requirementId === r.id);
    return !doc || doc.status !== 'verified';
  });
  return {
    application: app,
    details,
    requirements: requirements.map((r) => ({ ...r, required: isRequired(r, details.studentType) })),
    documents,
    history,
    classChoices,
    canApprove: REVIEWABLE.includes(app.status) && unverified.length === 0 && details.programOpen
      && (!classChoices || classChoices.problems.length === 0),    
    unverified: unverified.map((r) => r.name),
  };
}

/** Locks an application for a decision and checks it can still be decided. */
async function lockForDecision(conn, applicationId) {
  const [[app]] = await conn.query(
    `SELECT a.id, a.status, a.reference_no, a.student_id, a.term_id, s.user_id,
            CONCAT(s.first_name, ' ', s.last_name) AS name
       FROM enrollment_applications a JOIN students s ON s.id = a.student_id
      WHERE a.id = ? FOR UPDATE`,
    [applicationId]
  );
  if (!app || app.status === 'draft') throw new AppError(404, 'Application not found.');
  if (!REVIEWABLE.includes(app.status)) {
    throw new AppError(409, `This application is already ${STATUS_WORD[app.status].toLowerCase()}.`);
  }
  return app;
}

async function recordChange(conn, app, toStatus, remarks, adminUserId) {
  await conn.query(
    `INSERT INTO application_status_history (application_id, from_status, to_status, remarks, changed_by)
     VALUES (?, ?, ?, ?, ?)`,
    [app.id, app.status, toStatus, remarks || null, adminUserId]
  );
}

/** Opening a pending application marks it "under review" by this admin. */
async function startReview(applicationId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const app = await lockForDecision(conn, applicationId);
    if (app.status !== 'pending') return { status: app.status };
    await conn.query(
      "UPDATE enrollment_applications SET status = 'under_review', assigned_admin_id = ? WHERE id = ?",
      [adminUserId, app.id]
    );
    await recordChange(conn, app, 'under_review', 'Review started', adminUserId);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'application.review_started', entityType: 'application', entityId: app.id,
        summary: `Started reviewing ${app.reference_no} (${app.name})`, req,
      },
      conn
    );
    await notify(
      {
        userId: app.user_id, type: 'application_status', title: 'Your application is under review',
        body: `The registrar started reviewing ${app.reference_no}.`, linkUrl: '/pages/student/enrollment.html',
      },
      conn
    );
    return { status: 'under_review' };
  });
}

/** "Approve application": every required file must be verified first. */
async function approve(applicationId, adminUserId, req) {
  return withTransaction(async (conn) => {
    const app = await lockForDecision(conn, applicationId);
    const [[det]] = await conn.query('SELECT * FROM enrollment_application_details WHERE application_id = ?', [app.id]);
    const [[program]] = await conn.query('SELECT id, code FROM programs WHERE id = ? AND is_active = 1', [det.program_id || 0]);
    if (!program) throw new AppError(409, 'The selected program is closed. Return the application so the student can choose another.');

    const [requirements] = await conn.query(
      'SELECT id, name, requirement_rule AS rule FROM document_requirements WHERE is_active = 1'
    );
    const documents = await loadDocuments(conn, app.id);
    const unverified = requirements
      .filter((r) => isRequired(r, det.student_type))
      .filter((r) => !documents.some((d) => d.requirementId === r.id && d.status === 'verified'));
    if (unverified.length) {
      throw new AppError(409, 'Verify all required documents before approving this enrollment application.', {
        unverified: unverified.map((r) => r.name),   
      });
    }    
    
    // Irregular students: their chosen classes are checked again, with the
    // sections locked so a seat can't be given away twice (revision 7B).
    const irregular = await irregularService.isIrregular(app.student_id, conn);
    let chosen = null;
    if (irregular) {
      const ids = await irregularService.choiceIds(conn, app.id);
      if (!ids.length) {
        throw new AppError(409, 'This irregular student has not chosen any classes. Return the application so they can choose.');
      }
      const [sectionRows] = await conn.query(
        'SELECT DISTINCT section_id FROM classes WHERE id IN (?)', [ids]
      );
      await conn.query('SELECT id FROM sections WHERE id IN (?) FOR UPDATE', [sectionRows.map((r) => r.section_id)]);
      chosen = await irregularService.checkChoices(conn, ids, app.term_id);
      if (chosen.problems.length) {
        throw new AppError(409, `The chosen classes can't be approved: ${chosen.problems.join(' ')} Return the application so the student can change them.`);
      }

    }

    await conn.query(
      `UPDATE enrollment_applications
          SET status = 'approved', decided_by = ?, decided_at = NOW(), assigned_admin_id = IFNULL(assigned_admin_id, ?)
        WHERE id = ?`,
      [adminUserId, adminUserId, app.id]
    );
    await recordChange(conn, app, 'approved', 'Application approved', adminUserId);

    // The checked details become the student's official record.
    await conn.query(
      `UPDATE students
          SET classification = 'student', first_name = ?, middle_name = ?, last_name = ?, birth_date = ?, gender = ?,
              contact_number = ?, home_address = ?, emergency_contact_name = ?, emergency_contact_relationship = ?,
              emergency_contact_number = ?, department_id = ?, program_id = ?, year_level = ?, student_type = ?
        WHERE id = ?`,
      [det.first_name, det.middle_name, det.last_name, det.birth_date, det.gender, det.contact_number,
        det.home_address, det.emergency_contact_name, det.emergency_contact_relationship,
        det.emergency_contact_number, det.department_id, det.program_id, det.year_level, det.student_type,
        app.student_id]
    );
    await conn.query(
      'UPDATE users u JOIN students s ON s.user_id = u.id SET u.display_name = ? WHERE s.id = ?',
      [`${det.first_name} ${det.last_name}`, app.student_id]
    );
    
    // A freshman who signed up with a control number gets the official
    // student number now, automatically (same numbering as everyone else).
    const [[who]] = await conn.query(
      `SELECT s.student_number, s.admission_number, u.email
         FROM students s JOIN users u ON u.id = s.user_id WHERE s.id = ? FOR UPDATE`,
      [app.student_id]
    );
    let newStudentNumber = null;
    if (!who.student_number) {
      newStudentNumber = await nextStudentNumber(conn);
      await conn.query('UPDATE students SET student_number = ? WHERE id = ?', [newStudentNumber, app.student_id]);
      conn.afterCommit(() => sendMail({
        to: who.email,
        subject: `Your student number is ${newStudentNumber}`,
        text: [
          `Hello ${det.first_name},`,
          '',
          `Your enrollment application ${app.reference_no} was approved.`,
          `Your official student number is: ${newStudentNumber}`,
          '',
          'From now on, sign in to IskoolarLink with this student number (or your email).',
          `Your control number${who.admission_number ? ` (${who.admission_number})` : ''} no longer works for signing in.`,
                    chosen ? 'You are officially enrolled in your chosen classes.' : 'Your section will be assigned next.',
        ].join('\n'),
      }));
    }
    // The enrollment a section is assigned to next.
        if (chosen) {
      // Irregular: enrolled now in exactly the chosen classes, with no section.
      const [made] = await conn.query(
        `INSERT INTO student_enrollments
           (student_id, term_id, application_id, program_id, year_level, section_id, is_irregular, status,
            approved_by, approved_at, section_assigned_by, section_assigned_at)
         VALUES (?, ?, ?, ?, ?, NULL, 1, 'enrolled', ?, NOW(), ?, NOW())`,
        [app.student_id, app.term_id, app.id, det.program_id, det.year_level, adminUserId, adminUserId]
      );
      for (const c of chosen.classes) {
        await conn.query('INSERT INTO enrollment_subjects (enrollment_id, class_id) VALUES (?, ?)', [made.insertId, c.id]);
      }
    } else {
      // The enrollment a section is assigned to next.
      await conn.query(
        `INSERT INTO student_enrollments (student_id, term_id, application_id, program_id, year_level, status, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, 'approved', ?, NOW())`,
        [app.student_id, app.term_id, app.id, det.program_id, det.year_level, adminUserId]
      );
    }

    await logAudit(
      {
        actorUserId: adminUserId, action: 'application.approved', entityType: 'application', entityId: app.id,
                summary: `Approved ${app.reference_no} (${app.name})${chosen ? `; irregular, enrolled in ${chosen.classes.length} classes` : ''}${newStudentNumber ? `; student number ${newStudentNumber} assigned` : ''}`,
        req,
      },
      conn
    );
    await notify(
      {
        userId: app.user_id, type: 'application_status', title: 'Your application was approved',
        body: [
          `${app.reference_no} was approved.`,
          newStudentNumber ? `Your student number is ${newStudentNumber}; use it to sign in from now on.` : '',
          chosen
            ? `You are officially enrolled in your ${chosen.classes.length} chosen classes (${chosen.totalUnits} units).`
            : 'Your section will be assigned next.',
        ].filter(Boolean).join(' '),
        linkUrl: '/pages/student/enrollment.html',
      },
      conn
    );
      return { status: 'approved', studentNumber: newStudentNumber, irregular: Boolean(chosen) };
  });
}

/** "Return for compliance": the student fixes the listed items and resubmits. */
async function returnForCompliance(applicationId, notes, adminUserId, req) {
  return withTransaction(async (conn) => {
    const app = await lockForDecision(conn, applicationId);
    await conn.query(
      "UPDATE enrollment_applications SET status = 'for_compliance', compliance_notes = ? WHERE id = ?",
      [notes, app.id]
    );
    await recordChange(conn, app, 'for_compliance', notes, adminUserId);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'application.returned', entityType: 'application', entityId: app.id,
        summary: `Returned ${app.reference_no} (${app.name}) for compliance`, req,
      },
      conn
    );
    await notify(
      {
        userId: app.user_id, type: 'application_status', title: 'Corrections needed',
        body: notes.slice(0, 480), linkUrl: '/pages/student/enrollment.html',
      },
      conn
    );
    return { status: 'for_compliance' };
  });
}

/** "Reject application": the reason is shown to the student. */
async function reject(applicationId, reason, adminUserId, req) {
  return withTransaction(async (conn) => {
    const app = await lockForDecision(conn, applicationId);
    await conn.query(
      `UPDATE enrollment_applications SET status = 'rejected', decision_reason = ?, decided_by = ?, decided_at = NOW()
        WHERE id = ?`,
      [reason, adminUserId, app.id]
    );
    await recordChange(conn, app, 'rejected', reason, adminUserId);
    await logAudit(
      {
        actorUserId: adminUserId, action: 'application.rejected', entityType: 'application', entityId: app.id,
        summary: `Rejected ${app.reference_no} (${app.name})`, details: { reason }, req,
      },
      conn
    );
    await notify(
      {
        userId: app.user_id, type: 'application_status', title: 'Your application was not approved',
        body: reason.slice(0, 480), linkUrl: '/pages/student/enrollment.html',
      },
      conn
    );
    return { status: 'rejected' };
  });
}

// ======================= DOCUMENT VERIFICATION (A05) =======================

/**
 * The requirements queue.
 * @param filters { termId?, status?, requirementId?, departmentId?, search?, page? }
 */
async function listDocuments({ termId, status, requirementId, departmentId, search = '', page = 1 } = {}) {
  const term = await resolveTerm(termId);
  if (!term) return { term: null, stats: {}, documents: [], total: 0, page: 1, pageCount: 1, pageSize: PAGE_SIZE };

  const [[counts]] = await pool.query(
    `SELECT SUM(d.status = 'pending_verification') AS pending,
            COUNT(DISTINCT IF(d.status = 'pending_verification', a.id, NULL)) AS pending_apps,
            SUM(d.status = 'verified') AS verified, SUM(d.status = 'needs_resubmission') AS resubmit
       FROM enrollment_documents d JOIN enrollment_applications a ON a.id = d.application_id
      WHERE d.is_current = 1 AND a.term_id = ? AND a.status <> 'draft'`,
    [term.id]
  );
  // Required files that submitted applications still do not have.
  const [[{ missing }]] = await pool.query(
    `SELECT COUNT(*) AS missing
       FROM enrollment_applications a
       JOIN enrollment_application_details det ON det.application_id = a.id
       JOIN document_requirements r
         ON r.is_active = 1 AND (r.requirement_rule = 'required'
            OR (r.requirement_rule = 'new_students' AND det.student_type IN ('new', 'transferee'))
            OR (r.requirement_rule = 'freshman' AND det.student_type = 'new')
            OR (r.requirement_rule = 'transferee' AND det.student_type = 'transferee'))
       LEFT JOIN enrollment_documents d
         ON d.application_id = a.id AND d.requirement_id = r.id AND d.is_current = 1
      WHERE a.term_id = ? AND a.status IN ('pending', 'under_review', 'for_compliance') AND d.id IS NULL`,
    [term.id]
  );
  const n = (v) => Number(v) || 0;
  const stats = {
    pending: n(counts.pending), pendingApplications: n(counts.pending_apps),
    verified: n(counts.verified), needsResubmission: n(counts.resubmit), notSubmitted: n(missing),
  };

  const where = ['d.is_current = 1', 'a.term_id = ?', "a.status <> 'draft'"];
  const params = [term.id];
  if (status) { where.push('d.status = ?'); params.push(status); }
  if (requirementId) { where.push('d.requirement_id = ?'); params.push(requirementId); }
  if (departmentId) { where.push('det.department_id = ?'); params.push(departmentId); }
  if (search) {
    where.push(`(s.student_number LIKE ? OR CONCAT(s.first_name, ' ', s.last_name) LIKE ? OR r.name LIKE ? OR a.reference_no LIKE ?)`);
    params.push(likeOf(search), likeOf(search), likeOf(search), likeOf(search));
  }
  const from = `FROM enrollment_documents d
                JOIN enrollment_applications a ON a.id = d.application_id
                JOIN students s ON s.id = a.student_id
                JOIN document_requirements r ON r.id = d.requirement_id
                LEFT JOIN enrollment_application_details det ON det.application_id = a.id`;
  const whereSql = where.join(' AND ');
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${from} WHERE ${whereSql}`, params);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, Number(page) || 1), pageCount);
  const [rows] = await pool.query(
    `SELECT d.id, d.status, d.uploaded_at AS uploadedAt, d.original_name AS originalName, d.mime_type AS mimeType,
            d.first_previewed_at AS previewedAt,
            (SELECT r2.remarks FROM document_reviews r2 WHERE r2.document_id = d.id ORDER BY r2.id DESC LIMIT 1) AS remarks,
                        r.name AS requirementName, a.id AS applicationId, a.reference_no AS referenceNo,
            a.status AS applicationStatus, s.student_number AS studentNumber, CONCAT(s.first_name, ' ', s.last_name) AS studentName
       ${from}
      WHERE ${whereSql}
      ORDER BY FIELD(d.status, 'pending_verification', 'needs_resubmission', 'verified'), d.uploaded_at
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (safePage - 1) * PAGE_SIZE]
  );
    const [requirements] = await pool.query(
    'SELECT id, name FROM document_requirements WHERE is_active = 1 ORDER BY sort_order, id'
  );
  return { term, stats, requirements, documents: rows, total, page: safePage, pageCount, pageSize: PAGE_SIZE };
}

/**
 * Verify or ask for a new file. Verifying needs all three checklist ticks;
 * asking for a new file needs remarks the student will see.
 */
async function reviewDocument(documentId, { decision, remarks, checks }, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[doc]] = await conn.query(
      `SELECT d.id, d.status, d.is_current, r.name AS requirementName, a.id AS applicationId, a.status AS appStatus,
              a.reference_no, s.user_id
         FROM enrollment_documents d
         JOIN document_requirements r ON r.id = d.requirement_id
         JOIN enrollment_applications a ON a.id = d.application_id
         JOIN students s ON s.id = a.student_id
        WHERE d.id = ? FOR UPDATE`,
      [documentId]
    );
    if (!doc || !doc.is_current) throw new AppError(404, 'Document not found or replaced by a newer file.');
    if (!REVIEWABLE.includes(doc.appStatus)) {
      throw new AppError(409, `Documents can be reviewed while the application is pending or under review (it is ${STATUS_WORD[doc.appStatus] ? STATUS_WORD[doc.appStatus].toLowerCase() : doc.appStatus}).`);
    }
    const c = checks || {};
    if (decision === 'verified' && !(c.nameMatches && c.completeReadable && c.authorizedIssuer)) {
      throw new AppError(400, 'Tick all three checks before verifying.', { checks: 'Tick all three checks before verifying.' });
    }

    await conn.query(
      `INSERT INTO document_reviews (document_id, decision, remarks, check_name_matches, check_complete_readable,
                                     check_authorized_issuer, reviewed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [doc.id, decision, remarks || null, c.nameMatches ? 1 : 0, c.completeReadable ? 1 : 0, c.authorizedIssuer ? 1 : 0, adminUserId]
    );
    await conn.query('UPDATE enrollment_documents SET status = ? WHERE id = ?', [decision, doc.id]);
    await logAudit(
      {
        actorUserId: adminUserId, action: decision === 'verified' ? 'document.verified' : 'document.resubmission_requested',
        entityType: 'application', entityId: doc.applicationId,
        summary: `${decision === 'verified' ? 'Verified' : 'Asked for a new'} ${doc.requirementName} (${doc.reference_no})`, req,
      },
      conn
    );
    if (decision === 'needs_resubmission') {
      await notify(
        {
          userId: doc.user_id, type: 'document_review', title: `New file needed: ${doc.requirementName}`,
          body: remarks.slice(0, 480), linkUrl: '/pages/student/enrollment.html',
        },
        conn
      );
    }
    return { status: decision };
  });
}

/**
 * Any student's file, for an administrator. The first time an
 * administrator opens it, the file is marked as previewed (bulk
 * verification only accepts previewed files).
 */
async function getDocumentFile(documentId, adminUserId = null) {
  const [[doc]] = await pool.query(
    'SELECT stored_name, original_name, mime_type FROM enrollment_documents WHERE id = ?',
    [documentId]
  );
  if (!doc) throw new AppError(404, 'File not found.');
  const fullPath = fileStorage.filePath(doc.stored_name);
  if (!fs.existsSync(fullPath)) throw new AppError(404, 'File not found.');
  if (adminUserId) {
    await pool.query(
      `UPDATE enrollment_documents SET first_previewed_at = NOW(), first_previewed_by = ?
        WHERE id = ? AND first_previewed_at IS NULL`,
      [adminUserId, documentId]
    );
  }
  return { fullPath, name: doc.original_name, mime: doc.mime_type };
}

/**
 * Everything that happened to one requirement of one application, newest
 * first: every file the student uploaded and every review decision.
 */
async function documentHistory(documentId) {
  const [[doc]] = await pool.query(
    'SELECT application_id, requirement_id FROM enrollment_documents WHERE id = ?',
    [documentId]
  );
  if (!doc) throw new AppError(404, 'Document not found.');
  const [uploads] = await pool.query(
    `SELECT id, original_name AS fileName, uploaded_at AS at
       FROM enrollment_documents WHERE application_id = ? AND requirement_id = ?`,
    [doc.application_id, doc.requirement_id]
  );
  const [reviews] = await pool.query(
    `SELECT dr.id, dr.decision, dr.remarks, dr.reviewed_at AS at, u.display_name AS reviewer,
            d.id AS documentId, d.original_name AS fileName
       FROM document_reviews dr
       JOIN enrollment_documents d ON d.id = dr.document_id
       JOIN users u ON u.id = dr.reviewed_by
      WHERE d.application_id = ? AND d.requirement_id = ?`,
    [doc.application_id, doc.requirement_id]
  );
  const events = [
    ...uploads.map((u) => ({ type: 'uploaded', at: u.at, fileName: u.fileName, isThisFile: u.id === documentId })),
    ...reviews.map((r) => ({
      type: r.decision, at: r.at, reviewer: r.reviewer, remarks: r.remarks, fileName: r.fileName,
      isThisFile: r.documentId === documentId,
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at) || (a.type === 'uploaded' ? 1 : -1));
  return { history: events };
}

const BULK_MAX = 50;

/**
 * "Verify selected": verifies exactly the files the administrator ticked,
 * after they confirmed the three checks for all of them. All or nothing:
 * if any ticked file cannot be verified (not previewed yet, replaced by a
 * newer upload, already decided, application not under review), nothing
 * is saved and the message says which files and why.
 */
async function bulkVerify(documentIds, checks, adminUserId, req) {
  const ids = [...new Set((documentIds || []).map(Number))].filter((n) => n > 0);
  if (!ids.length) throw new AppError(400, 'Tick at least one file.');
  if (ids.length > BULK_MAX) throw new AppError(400, `Verify at most ${BULK_MAX} files at a time.`);
  const c = checks || {};
  if (!(c.nameMatches && c.completeReadable && c.authorizedIssuer)) {
    throw new AppError(400, 'Tick all three checks to confirm them for every selected file.', { checks: 'Tick all three checks.' });
  }

  return withTransaction(async (conn) => {
    const [docs] = await conn.query(
      `SELECT d.id, d.status, d.is_current, d.first_previewed_at, r.name AS requirementName,
              a.id AS applicationId, a.status AS appStatus, a.reference_no,
              CONCAT(s.first_name, ' ', s.last_name) AS studentName
         FROM enrollment_documents d
         JOIN document_requirements r ON r.id = d.requirement_id
         JOIN enrollment_applications a ON a.id = d.application_id
         JOIN students s ON s.id = a.student_id
        WHERE d.id IN (?) FOR UPDATE`,
      [ids]
    );
    const byId = new Map(docs.map((d) => [d.id, d]));
    const problems = [];
    for (const id of ids) {
      const d = byId.get(id);
      const who = d ? `${d.studentName}: ${d.requirementName}` : `File #${id}`;
      if (!d || !d.is_current) problems.push(`${who} was replaced by a newer file`);
      else if (d.status !== 'pending_verification') problems.push(`${who} is already ${d.status === 'verified' ? 'verified' : 'marked for resubmission'}`);
      else if (!REVIEWABLE.includes(d.appStatus)) problems.push(`${who} belongs to an application that is not pending or under review`);
      else if (!d.first_previewed_at) problems.push(`${who} has not been previewed yet`);
    }
    if (problems.length) {
      const shown = problems.slice(0, 5).join('; ');
      throw new AppError(409, `Nothing was verified. ${shown}${problems.length > 5 ? `; and ${problems.length - 5} more` : ''}.`);
    }

    for (const id of ids) {
      const d = byId.get(id);
      await conn.query(
        `INSERT INTO document_reviews (document_id, decision, remarks, check_name_matches, check_complete_readable,
                                       check_authorized_issuer, reviewed_by)
         VALUES (?, 'verified', NULL, 1, 1, 1, ?)`,
        [id, adminUserId]
      );
      await conn.query("UPDATE enrollment_documents SET status = 'verified' WHERE id = ?", [id]);
      await logAudit(
        {
          actorUserId: adminUserId, action: 'document.verified', entityType: 'application', entityId: d.applicationId,
          summary: `Verified ${d.requirementName} (${d.reference_no})`, details: { bulk: true }, req,
        },
        conn
      );
    }
    await logAudit(
      {
        actorUserId: adminUserId, action: 'document.bulk_verified', entityType: 'document', entityId: null,
        summary: `Verified ${ids.length} selected file${ids.length === 1 ? '' : 's'} in one action`,
        details: { documentIds: ids }, req,
      },
      conn
    );
    return { verified: ids.length };
  });
}

module.exports = {
  listApplications,
  getApplication,
  startReview,
  approve,
  returnForCompliance,
  reject,
  listDocuments,
  reviewDocument,
  getDocumentFile,
  documentHistory,
  bulkVerify,
  BULK_MAX,
};