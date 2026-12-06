// backend/services/signupAdminService.js
// The administrator's side of student sign-up: the list of requests, the
// one-time approval (one at a time or in bulk) and rejection.
//
// Approving creates the account in ONE transaction:
//   - a new user + student record (status active, the password the
//     student chose), or, for a returnee with a closed account, that
//     account is reopened (same student number and history);
//   - the Data Privacy Notice acceptance from the sign-up is recorded;
//   - the stored password hash is removed from the request.
// Continuing students and returnees become "student" with their student
// number. Freshmen become "applicant" with their control number; their
// student number is assigned when their enrollment is approved.
//
// A request can be approved when its details MATCHED the records, or -
// when they didn't - after the student uploaded a proof document and the
// administrator confirms they checked it. Only matched requests with no
// notes can be approved in bulk. Blocked requests can only be rejected.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');
const { matchRequest, describe } = require('./signupMatchService');
const { TYPE_LABEL } = require('./signupService');
const signupProofService = require('./signupProofService');

const PAGE_SIZE = 25;
const REVIEWABLE = ['pending_review', 'needs_documents'];
const BULK_MAX = 100;

const ymd = (value) => (value instanceof Date
  ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(value)
  : (value ? String(value).slice(0, 10) : null));

function parseDetails(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/** Can this request be approved at all? With a proof check? In bulk? */
function eligibility(row) {
  const details = parseDetails(row.match_details);
  const flags = (details && details.flags) || [];
  const open = REVIEWABLE.includes(row.status);
  const matched = row.match_result === 'matched';
  const hasProof = Number(row.doc_count || 0) > 0;
  const approvable = open && (matched || (hasProof && row.match_result !== 'blocked'));
  return {
    approvable,
    needsProofCheck: approvable && !matched,
    bulk: open && matched && flags.length === 0,
    flags,
    hasProof,
  };
}

// How many proof files a request has (added to every request query).
const DOC_COUNT = `(SELECT COUNT(*) FROM registration_documents d
                     WHERE d.request_id = r.id AND d.deleted_at IS NULL) AS doc_count`;

function toListItem(row) {
  const { approvable, needsProofCheck, bulk, flags, hasProof } = eligibility(row);  return {
    id: row.id,
    requestType: row.request_type,
    typeLabel: TYPE_LABEL[row.request_type],
    idNumber: row.id_number,
    name: `${row.last_name}, ${row.first_name}${row.middle_name ? ` ${row.middle_name}` : ''}`,
    email: row.email,
    birthDate: ymd(row.birth_date),
    status: row.status,
    matchResult: row.match_result,
    flagCount: flags.length,
    approvable,
    needsProofCheck,
    bulkEligible: bulk,
    hasProof,
    proofRequested: Boolean(row.proof_requested_at),
    submittedAt: row.email_verified_at,
    decidedAt: row.decided_at,
  };
}

// ------------------------------------------------------------ list
/**
 * One page of requests.
 * view: 'open' (waiting), 'approved', 'rejected'
 * match: '', 'matched', 'review' (anything not cleanly matched)
 * type: '', 'continuing', 'returnee', 'freshman'
 */
async function list({ view = 'open', match = '', type = '', q = '', page = 1 } = {}) {
  await signupProofService.purgeOld(); // delete old proof files (retention setting)
  const where = ['r.email_verified_at IS NOT NULL'];
  const params = [];
  if (view === 'approved' || view === 'rejected') {
    where.push('r.status = ?');
    params.push(view);
  } else {
    where.push('r.status IN (?)');
    params.push(REVIEWABLE);
  }
  if (['continuing', 'returnee', 'freshman'].includes(type)) {
    where.push('r.request_type = ?');
    params.push(type);
  }
  if (match === 'matched') {
    where.push("r.match_result = 'matched' AND JSON_LENGTH(JSON_EXTRACT(r.match_details, '$.flags')) = 0");
  } else if (match === 'review') {
    where.push("(r.match_result IS NULL OR r.match_result <> 'matched' OR JSON_LENGTH(JSON_EXTRACT(r.match_details, '$.flags')) > 0)");
  }
  const search = String(q || '').trim();
  if (search) {
    where.push("(r.id_number LIKE ? OR r.email LIKE ? OR CONCAT(r.last_name, ', ', r.first_name) LIKE ? OR CONCAT(r.first_name, ' ', r.last_name) LIKE ?)");
    params.push(...Array(4).fill(`%${search}%`));
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM registration_requests r ${whereSql}`, params);
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const [rows] = await pool.query(
    `SELECT r.*, ${DOC_COUNT} FROM registration_requests r ${whereSql}      ORDER BY ${view === 'open' ? 'r.email_verified_at ASC' : 'r.decided_at DESC'}, r.id
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (current - 1) * PAGE_SIZE]
  );
  const [[counts]] = await pool.query(
    `SELECT SUM(status IN ('pending_review','needs_documents')) AS open,
            SUM(status = 'approved') AS approved,
            SUM(status = 'rejected') AS rejected
       FROM registration_requests WHERE email_verified_at IS NOT NULL`
  );
  return {
    requests: rows.map(toListItem),
    total: Number(total),
    page: current,
    pages,
    counts: { open: Number(counts.open || 0), approved: Number(counts.approved || 0), rejected: Number(counts.rejected || 0) },
  };
}

/** Number of requests waiting (for the menu badge). */
async function openCount() {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS n FROM registration_requests
      WHERE email_verified_at IS NOT NULL AND status IN ('pending_review','needs_documents')`
  );
  return Number(row.n);
}

// ------------------------------------------------------------ detail
async function detail(id) {
  const [[row]] = await pool.query(
    `SELECT r.*, ${DOC_COUNT}, u.display_name AS decided_by_name
       FROM registration_requests r LEFT JOIN users u ON u.id = r.decided_by
      WHERE r.id = ? AND r.email_verified_at IS NOT NULL`,
    [id]
  );
  if (!row) throw new AppError(404, 'That sign-up request was not found.');
  const details = parseDetails(row.match_details);

  // The record it was compared with, side by side.
  let record = null;
  if (row.official_record_id) {
    const [[r]] = await pool.query(
      `SELECT o.student_number AS number, o.last_name AS lastName, o.first_name AS firstName, o.middle_name AS middleName,
              DATE_FORMAT(o.birth_date, '%Y-%m-%d') AS birthDate, p.code AS programCode, o.record_status AS status
         FROM official_student_records o LEFT JOIN programs p ON p.id = o.program_id WHERE o.id = ?`,
      [row.official_record_id]
    );
    record = r ? { kind: 'Official student record', ...r } : null;
  } else if (row.admission_record_id) {
    const [[r]] = await pool.query(
      `SELECT a.admission_number AS number, a.last_name AS lastName, a.first_name AS firstName, a.middle_name AS middleName,
              DATE_FORMAT(a.birth_date, '%Y-%m-%d') AS birthDate, p.code AS programCode, a.exam_result AS status,
              a.academic_year AS academicYear
         FROM admission_records a LEFT JOIN programs p ON p.id = a.program_id WHERE a.id = ?`,
      [row.admission_record_id]
    );
    record = r ? { kind: 'Admission record', ...r } : null;
  } else if (details && details.source === 'account') {
    const [[r]] = await pool.query(
      `SELECT s.student_number AS number, s.last_name AS lastName, s.first_name AS firstName, s.middle_name AS middleName,
              DATE_FORMAT(s.birth_date, '%Y-%m-%d') AS birthDate, p.code AS programCode
         FROM students s LEFT JOIN programs p ON p.id = s.program_id WHERE s.student_number = ?`,
      [row.id_number]
    );
    record = r ? { kind: 'Closed IskoolarLink account', ...r } : null;
  }

  return {
    request: {
      ...toListItem(row),
      lastName: row.last_name,
      firstName: row.first_name,
      middleName: row.middle_name,
      agreedAt: row.agreed_at,
      submittedFrom: row.ip_address,
      decisionReason: row.decision_reason,
      decidedBy: row.decided_by_name || null,
      proofRequestedAt: row.proof_requested_at,
      proofNote: row.proof_note,
    },
    documents: await signupProofService.documentsOf(row.id),
    record,
    fields: details ? details.fields : null,
    flags: describe(details),
  };
}

// ------------------------------------------------------------ approve
async function campusText() {
  const s = await getSettings(['campus_university_name', 'campus_name', 'registrar_email']);
  return s;
}

/** Approves one request inside an open transaction. Returns what was done. */
async function approveIn(conn, id, adminUserId, req, { bulk = false, proofChecked = false } = {}) {
  const [[row]] = await conn.query(`SELECT r.*, ${DOC_COUNT} FROM registration_requests r WHERE r.id = ? FOR UPDATE`, [id]);
  if (!row || !row.email_verified_at) throw new AppError(404, 'That sign-up request was not found.');
  if (!REVIEWABLE.includes(row.status)) throw new AppError(409, `This request was already ${row.status}.`);
  const { approvable, needsProofCheck, bulk: bulkOk } = eligibility(row);
  if (!approvable) {
    throw new AppError(409, row.match_result === 'blocked'
      ? 'This request can\'t be approved (see the notes). Reject it with a reason.'
      : 'This request doesn\'t match the official records. Update the records and Check again, ask the student for a proof document, or reject it.');
  }
  if (bulk && !bulkOk) throw new AppError(409, 'This request has notes to review, so it must be approved on its own.');
  if (needsProofCheck && !proofChecked) {
    throw new AppError(400, 'Confirm that you checked the uploaded document before approving.');
  }

  const [[emailTaken]] = await conn.query('SELECT id FROM users WHERE email = ? AND id <> ?', [row.email, row.existing_user_id || 0]);
  if (emailTaken) throw new AppError(409, 'Another account now uses this email.');

  const freshman = row.request_type === 'freshman';
    // Program, department and year level from the record, when known.
  // Freshmen start at year 1.
  let programId = null;
  let yearLevel = freshman ? 1 : null;
  if (row.official_record_id) {
    [[{ program_id: programId, year_level: yearLevel }]] = await conn.query(
      'SELECT program_id, year_level FROM official_student_records WHERE id = ?', [row.official_record_id]
    );
  }
  let departmentId = null;
  if (programId) [[{ department_id: departmentId }]] = await conn.query('SELECT department_id FROM programs WHERE id = ?', [programId]);

  const displayName = `${row.first_name} ${row.last_name}`;
  let userId;
  let restored = false;

  if (row.existing_user_id) {
    // Returnee: reopen the closed account (keeps the number and history).
    userId = row.existing_user_id;
    restored = true;
    await conn.query(
      `UPDATE users SET email = ?, password_hash = ?, status = 'active', display_name = ?,
              password_changed_at = NOW(), failed_login_count = 0, locked_until = NULL
        WHERE id = ?`,
      [row.email, row.password_hash, displayName, userId]
    );
    await conn.query(
      `UPDATE students SET is_archived = 0, archived_at = NULL, archived_by = NULL,
        first_name = ?, middle_name = ?, last_name = ?, birth_date = ?,
        year_level = COALESCE(?, year_level)
        WHERE user_id = ?`,
      [row.first_name, row.middle_name, row.last_name, row.birth_date, yearLevel, userId]
    );
  } else {
    const [[numberTaken]] = await conn.query(
      'SELECT id FROM students WHERE student_number = ? OR admission_number = ?', [row.id_number, row.id_number]
    );
    if (numberTaken) throw new AppError(409, 'Another account now uses this number.');

    const [user] = await conn.query(
      `INSERT INTO users (role, email, password_hash, status, display_name, created_by, password_changed_at)
       VALUES ('student', ?, ?, 'active', ?, ?, NOW())`,
      [row.email, row.password_hash, displayName, adminUserId]
    );
    userId = user.insertId;
    await conn.query(
      `INSERT INTO students (user_id, student_number, admission_number, classification, first_name, middle_name,
                  last_name, birth_date, department_id, program_id, year_level, student_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, freshman ? null : row.id_number, freshman ? row.id_number : null, freshman ? 'applicant' : 'student',
        row.first_name, row.middle_name, row.last_name, row.birth_date, departmentId, programId, yearLevel,
        freshman ? 'new' : 'continuing']
    );
  }

  // The notice they agreed to while signing up.
  if (row.agreement_document_id) {
    await conn.query(
      `INSERT IGNORE INTO agreement_acceptances (user_id, document_id, content_hash, accepted_at, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, row.agreement_document_id, row.agreement_hash, row.agreed_at, row.ip_address, row.user_agent]
    );
  }

  await conn.query(
    `UPDATE registration_requests
        SET status = 'approved', decided_by = ?, decided_at = NOW(), created_user_id = ?, password_hash = ''
      WHERE id = ?`,
    [adminUserId, userId, row.id]
  );
  await logAudit({
    actorUserId: adminUserId, action: 'registration.approved', entityType: 'registration_request', entityId: row.id,
    summary: `${restored ? 'Restored' : 'Approved'} ${TYPE_LABEL[row.request_type].toLowerCase()} account for ${displayName} (${row.id_number})${bulk ? ' in a bulk approval' : ''}`,
    details: { userId, restored, bulk, approvedWithProof: needsProofCheck },
    req,
  }, conn);

  const s = await campusText();
  conn.afterCommit(() => sendMail({
    to: row.email,
    subject: `Your IskoolarLink account is approved – ${s.campus_university_name} ${s.campus_name}`,
    text: [
      `Hello ${row.first_name},`,
      '',
      restored
        ? 'Welcome back. The registrar approved your sign-up and your IskoolarLink account is open again.'
        : 'The registrar approved your sign-up. Your IskoolarLink student account is ready.',
      '',
      `Sign in on the Student tab with your ${freshman ? 'control number' : 'student number'} (${row.id_number}) or this email, and the password you chose.`,
      'You will also be asked for a code sent to this email each time you sign in.',
      freshman ? 'Next, complete your enrollment in the portal. Your student number is given when your enrollment is approved.' : '',
      '',
      `Questions? Contact the registrar at ${s.registrar_email}.`,
    ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n'),
  }));
  return { id: row.id, userId, restored };
}

async function approve(id, adminUserId, req, { proofChecked = false } = {}) {
  return withTransaction((conn) => approveIn(conn, id, adminUserId, req, { proofChecked }));
}

/** Approves many matched requests. Each is saved on its own; problems are skipped. */
async function bulkApprove(ids, adminUserId, req) {
  const unique = [...new Set(ids.map(Number))].slice(0, BULK_MAX);
  const approved = [];
  const skipped = [];
  for (const id of unique) {
    try {
      await withTransaction((conn) => approveIn(conn, id, adminUserId, req, { bulk: true }));
      approved.push(id);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      skipped.push({ id, reason: error.message });
    }
  }
  await logAudit({
    actorUserId: adminUserId, action: 'registration.bulk_approved', entityType: 'registration_request', entityId: null,
    summary: `Bulk approval: ${approved.length} approved, ${skipped.length} skipped`,
    details: { approved, skipped },
    req,
  });
  return { approved: approved.length, skipped };
}

// ------------------------------------------------------------ reject
async function rejectIn(conn, id, reason, adminUserId, req) {
  const [[row]] = await conn.query('SELECT * FROM registration_requests WHERE id = ? FOR UPDATE', [id]);
  if (!row || !row.email_verified_at) throw new AppError(404, 'That sign-up request was not found.');
  if (!REVIEWABLE.includes(row.status)) throw new AppError(409, `This request was already ${row.status}.`);

  await conn.query(
    `UPDATE registration_requests
        SET status = 'rejected', decided_by = ?, decided_at = NOW(), decision_reason = ?, password_hash = ''
      WHERE id = ?`,
    [adminUserId, reason, row.id]
  );
  await logAudit({
    actorUserId: adminUserId, action: 'registration.rejected', entityType: 'registration_request', entityId: row.id,
    summary: `Rejected sign-up ${row.id_number} (${row.first_name} ${row.last_name})`,
    details: { reason },
    req,
  }, conn);

  const s = await campusText();
  conn.afterCommit(() => sendMail({
    to: row.email,
    subject: 'About your IskoolarLink sign-up',
    text: [
      `Hello ${row.first_name},`,
      '',
      'The registrar could not approve your IskoolarLink sign-up.',
      `Reason: ${reason}`,
      '',
      'No account was created and the password you chose was deleted.',
      `If you think this is a mistake, contact the registrar at ${s.registrar_email}. You may sign up again once it is sorted out.`,
    ].join('\n'),
  }));
}

async function reject(id, reason, adminUserId, req) {
  await withTransaction((conn) => rejectIn(conn, id, reason, adminUserId, req));
}

async function bulkReject(ids, reason, adminUserId, req) {
  const unique = [...new Set(ids.map(Number))].slice(0, BULK_MAX);
  let rejected = 0;
  const skipped = [];
  for (const id of unique) {
    try {
      await withTransaction((conn) => rejectIn(conn, id, reason, adminUserId, req));
      rejected += 1;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      skipped.push({ id, reason: error.message });
    }
  }
  return { rejected, skipped };
}

// ------------------------------------------------------------ check again
/** Matches a waiting request again (e.g. after the records were updated). */
async function recheck(id, req) {
  return withTransaction(async (conn) => {
    const [[row]] = await conn.query('SELECT status, email_verified_at FROM registration_requests WHERE id = ? FOR UPDATE', [id]);
    if (!row || !row.email_verified_at) throw new AppError(404, 'That sign-up request was not found.');
    if (!REVIEWABLE.includes(row.status)) throw new AppError(409, `This request was already ${row.status}.`);
    return matchRequest(conn, id, req);
  });
}

/** Ask the student for a proof document (records didn't match). */
async function requestProof(id, note, adminUserId, req) {
  return signupProofService.requestProof(id, note, adminUserId, req);
}

/** One uploaded proof file, for the administrator. */
async function proofFile(id, documentId) {
  return signupProofService.adminFile(id, documentId);
}

module.exports = {
  BULK_MAX,
  requestProof,
  proofFile,
  list,
  openCount,
  detail,
  approve,
  bulkApprove,
  reject,
  bulkReject,
  recheck,
};