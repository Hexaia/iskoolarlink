// backend/services/signupService.js
// Student self-registration: the sign-up form and the email code.
//
//   1. start   - checks the form, saves a sign-up REQUEST (not an account)
//                with the bcrypt-hashed password, and emails a 6-digit code
//   2. verify  - checks the code; the request then waits for an
//                administrator (one-time approval)
//   3. resend  - a new code, with a cooldown and a limit per hour
//
// The browser's session remembers which request is in progress
// (req.session.registration), so nobody can verify someone else's request.
// Codes are stored only as HMAC-SHA256 hashes. The rules come from
// system_settings (registration_* rows).

const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { checkPasswordStrength, normalizeEmail, isStudentNumber } = require('../utils/security');
const { normalizeStudentNumber } = require('../utils/normalize');
const { hashPassword } = require('../utils/passwords');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');
const { parseDate } = require('./recordService');
const { matchRequest } = require('./signupMatchService');

const TYPES = ['continuing', 'returnee', 'freshman'];
const TYPE_LABEL = { continuing: 'Continuing student', returnee: 'Returnee', freshman: 'Incoming freshman' };
const OPEN_STATUSES = ['email_unverified', 'pending_review', 'needs_documents'];

// ---------------------------------------------------------------- helpers
const hash = (value) => crypto.createHmac('sha256', env.sessionSecret).update(value).digest('hex');
function sameHash(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const squash = (v) => String(v === null || v === undefined ? '' : v).trim().replace(/\s+/g, ' ');

function maskEmail(email) {
  const [name, domain] = String(email).split('@');
  if (!domain) return '***';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(3, name.length - 1))}@${domain}`;
}

async function getRules() {
  const s = await getSettings([
    'registration_open',
    'registration_code_ttl_minutes',
    'registration_code_max_attempts',
    'registration_resend_cooldown_seconds',
    'registration_max_codes_per_hour',
    'registration_unverified_expiry_hours',
  ]);
  return {
    open: s.registration_open !== false,
    ttlMinutes: s.registration_code_ttl_minutes || 10,
    maxAttempts: s.registration_code_max_attempts || 5,
    cooldownSeconds: s.registration_resend_cooldown_seconds || 60,
    maxCodesPerHour: s.registration_max_codes_per_hour || 5,
    expiryHours: s.registration_unverified_expiry_hours || 24,
  };
}

/** The newest student User Agreement and Data Privacy Notice, or null. */
async function currentNotice(db = pool) {
  const [[doc]] = await db.query(
    `SELECT id, version_label AS versionLabel, title, body, content_hash AS contentHash,
            DATE_FORMAT(effective_date, '%Y-%m-%d') AS effectiveDate
       FROM legal_documents
      WHERE id = (SELECT MAX(id) FROM legal_documents WHERE audience = 'student' AND doc_type = 'combined')`
  );
  return doc || null;
}

/** Unverified sign-ups older than the limit stop blocking their number and email. */
async function expireStale(db, rules) {
  await db.query(
    `UPDATE registration_requests SET status = 'expired', email_code_hash = NULL
      WHERE status = 'email_unverified' AND created_at < NOW() - INTERVAL ? HOUR`,
    [rules.expiryHours]
  );
}

// ---------------------------------------------------------------- the page
/** What the sign-up page needs before the person types anything. */
async function pageInfo() {
  const rules = await getRules();
  const notice = await currentNotice();
  return {
    open: rules.open && Boolean(notice),
    reason: !rules.open
      ? 'Student sign-up is closed right now. Please contact the registrar.'
      : (!notice ? 'Student sign-up opens once the school publishes the Data Privacy Notice.' : null),
    notice,
    codeMinutes: rules.ttlMinutes,
  };
}

/** Checks the form. Returns { clean, errors }. */
function checkForm(input) {
  const errors = {};
  const clean = {};

  clean.requestType = TYPES.includes(input.requestType) ? input.requestType : null;
  if (!clean.requestType) errors.requestType = 'Choose who you are.';

  // Student numbers typed as 202600142 become 2026-00142; control numbers are upper-cased.
  const number = input.requestType === 'freshman' ? squash(input.idNumber).toUpperCase() : normalizeStudentNumber(input.idNumber);  clean.idNumber = number;
  if (clean.requestType === 'freshman') {
    if (!/^[A-Z0-9][A-Z0-9-]{2,29}$/.test(number)) errors.idNumber = 'Enter your control number exactly as given by the school.';
  } else if (clean.requestType && !isStudentNumber(number)) {
    errors.idNumber = 'Enter your student number, e.g. 2026-00142.';
  }

  for (const [field, label] of [['lastName', 'Last name'], ['firstName', 'First name']]) {
    clean[field] = squash(input[field]);
    if (!clean[field]) errors[field] = `${label} is required.`;
    else if (clean[field].length > 80) errors[field] = `${label} is too long.`;
  }
  clean.middleName = squash(input.middleName) || null;
  if (clean.middleName && clean.middleName.length > 80) errors.middleName = 'Middle name is too long.';

  clean.birthDate = parseDate(input.birthDate);
  if (!clean.birthDate) errors.birthDate = 'Enter your birth date.';

  clean.email = normalizeEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email) || clean.email.length > 191) {
    errors.email = 'Enter a valid email address.';
  }

  const password = typeof input.password === 'string' ? input.password : '';
  const problems = checkPasswordStrength(password, {
    email: clean.email, name: `${clean.firstName || ''} ${clean.lastName || ''}`,
  });
  if (problems.length) errors.password = problems.join(' ');
  else if (input.confirmPassword !== password) errors.confirmPassword = 'The two passwords do not match.';
  clean.password = password;

  if (input.agree !== true) errors.agree = 'You must read and agree to the notice to sign up.';
  clean.noticeId = Number(input.noticeId) || null;
  return { clean, errors };
}

// ---------------------------------------------------------------- the code
/**
 * Makes a new code for the request (inside a transaction, with the row
 * locked) and emails it after COMMIT. Enforces the cooldown and the
 * per-hour limit. Returns the code's lifetime.
 */
async function issueCode(conn, request, rules, req) {
  const [[timing]] = await conn.query(
    `SELECT TIMESTAMPDIFF(SECOND, email_code_sent_at, NOW()) AS sinceLast,
            TIMESTAMPDIFF(SECOND, email_codes_window_at, NOW()) AS windowAge
       FROM registration_requests WHERE id = ?`,
    [request.id]
  );
  if (timing.sinceLast !== null && Number(timing.sinceLast) < rules.cooldownSeconds) {
    const wait = rules.cooldownSeconds - Number(timing.sinceLast);
    throw new AppError(429, `Please wait ${wait} seconds before requesting another code.`, { retryAfterSeconds: wait });
  }
  const newWindow = timing.windowAge === null || Number(timing.windowAge) >= 3600;
  if (!newWindow && request.email_codes_sent >= rules.maxCodesPerHour) {
    const minutes = Math.max(1, Math.ceil((3600 - Number(timing.windowAge)) / 60));
    throw new AppError(429, `Too many codes were requested. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      { retryAfterSeconds: 3600 - Number(timing.windowAge) });
  }

  const code = newCode();
  await conn.query(
    `UPDATE registration_requests
        SET email_code_hash = ?, email_code_expires_at = NOW() + INTERVAL ? MINUTE, email_code_attempts = 0,
            email_code_sent_at = NOW(),
            email_codes_sent = IF(?, 1, email_codes_sent + 1),
            email_codes_window_at = IF(?, NOW(), email_codes_window_at)
      WHERE id = ?`,
    [hash(`reg:${request.id}:${code}`), rules.ttlMinutes, newWindow, newWindow, request.id]
  );
  await logAudit({
    actorUserId: null, action: 'registration.code_sent', entityType: 'registration_request', entityId: request.id,
    summary: `Sign-up code sent to ${maskEmail(request.email)}`, req,
  }, conn);

  conn.afterCommit(() => sendMail({
    to: request.email,
    subject: `${code} is your IskoolarLink sign-up code`,
    text: [
      `Hello ${request.first_name},`,
      '',
      `Your IskoolarLink sign-up code is: ${code}`,
      '',
      `It expires in ${rules.ttlMinutes} minutes and works once.`,
      'Never share this code. IskoolarLink staff will never ask for it.',
      'If you did not sign up for IskoolarLink, ignore this email; no account will be created.',
    ].join('\n'),
  }));
}

function progress(request, rules) {
  return {
    status: request.status,
    requestType: request.request_type,
    typeLabel: TYPE_LABEL[request.request_type],
    maskedEmail: maskEmail(request.email),
    expiresInMinutes: rules.ttlMinutes,
    resendInSeconds: rules.cooldownSeconds,
  };
}

// ---------------------------------------------------------------- 1. start
/**
 * Saves a sign-up request and emails the code.
 * @returns {{ requestId, ...progress }}
 */
async function start(input, req) {
  const rules = await getRules();
  const notice = await currentNotice();
  if (!rules.open || !notice) {
    throw new AppError(403, rules.open
      ? 'Student sign-up opens once the school publishes the Data Privacy Notice.'
      : 'Student sign-up is closed right now. Please contact the registrar.');
  }

  const { clean, errors } = checkForm(input);
  if (Object.keys(errors).length) throw new AppError(400, 'A few details are missing or invalid.', errors);
  if (clean.noticeId !== notice.id) {
    throw new AppError(409, 'The Data Privacy Notice was updated while you were signing up. Please reload the page and read it again.');
  }

  // Hash before the transaction: bcrypt is slow and needs no lock.
  const passwordHash = await hashPassword(clean.password);

  const request = await withTransaction(async (conn) => {
    await expireStale(conn, rules);

    // Already a user?
    const [[byEmail]] = await conn.query('SELECT id FROM users WHERE email = ?', [clean.email]);
    if (byEmail) {
      throw new AppError(409, 'This email already has an IskoolarLink account. Sign in, or use Forgot password.',
        { email: 'Already used by an account.' });
    }
    const [[byNumber]] = await conn.query(
      'SELECT id FROM students WHERE student_number = ? OR admission_number = ?', [clean.idNumber, clean.idNumber]
    );
    if (byNumber && clean.requestType !== 'returnee') {
      throw new AppError(409, 'This number already has an IskoolarLink account. Sign in, or use Forgot password. If that account was closed, choose "Returnee".',
        { idNumber: 'Already has an account.' });
    }

    // Another open sign-up for the same number or email?
    const [open] = await conn.query(
      `SELECT id, status, email, id_number FROM registration_requests
        WHERE (id_number = ? OR email = ?) AND status IN (?) FOR UPDATE`,
      [clean.idNumber, clean.email, OPEN_STATUSES]
    );
    for (const other of open) {
      if (other.status !== 'email_unverified') {
        throw new AppError(409, 'A sign-up with this number or email is already waiting for the registrar. You will get an email when it is decided.');
      }
    }
    // An unfinished one (email never verified) is replaced by this new one.
    if (open.length) {
      await conn.query(
        `UPDATE registration_requests SET status = 'expired', email_code_hash = NULL WHERE id IN (?)`,
        [open.map((o) => o.id)]
      );
    }

    const userAgent = String(req.get('user-agent') || '').slice(0, 255) || null;
    const [result] = await conn.query(
      `INSERT INTO registration_requests
         (request_type, id_number, last_name, first_name, middle_name, birth_date, email, password_hash,
          agreement_document_id, agreement_hash, agreed_at, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?)`,
      [clean.requestType, clean.idNumber, clean.lastName, clean.firstName, clean.middleName, clean.birthDate,
        clean.email, passwordHash, notice.id, notice.contentHash, req.ip, userAgent]
    );
    const [[row]] = await conn.query('SELECT * FROM registration_requests WHERE id = ?', [result.insertId]);
    await logAudit({
      actorUserId: null, action: 'registration.started', entityType: 'registration_request', entityId: row.id,
      summary: `${TYPE_LABEL[row.request_type]} sign-up started for ${row.id_number}`,
      details: { noticeVersion: notice.versionLabel },
      req,
    }, conn);
    await issueCode(conn, row, rules, req);
    return row;
  });

  return { requestId: request.id, ...progress(request, rules) };
}

// ---------------------------------------------------------------- 2. verify
async function lockedRequest(conn, requestId) {
  const [[row]] = await conn.query('SELECT * FROM registration_requests WHERE id = ? FOR UPDATE', [requestId]);
  if (!row || row.status === 'expired') {
    throw new AppError(410, 'This sign-up has expired. Please start again.', { restart: true });
  }
  return row;
}

/**
 * Checks the emailed code. A wrong code counts as a try even though the
 * request fails, so the problem is returned from the transaction (which
 * then commits) and thrown afterwards.
 */
async function verify(requestId, code, req) {
  const rules = await getRules();
  const outcome = await withTransaction(async (conn) => {
    const row = await lockedRequest(conn, requestId);
    if (row.status !== 'email_unverified') return { done: true, row };

    const [[live]] = await conn.query(
      'SELECT email_code_expires_at > NOW() AS fresh FROM registration_requests WHERE id = ?', [row.id]
    );
    if (!row.email_code_hash || !Number(live.fresh)) {
      return { problem: new AppError(400, 'This code has expired. Send a new code.', { code: 'Expired. Send a new code.' }) };
    }
    if (!sameHash(hash(`reg:${row.id}:${String(code).trim()}`), row.email_code_hash)) {
      const attempts = row.email_code_attempts + 1;
      const used = attempts >= rules.maxAttempts;
      await conn.query(
        `UPDATE registration_requests SET email_code_attempts = ?, email_code_hash = IF(?, NULL, email_code_hash) WHERE id = ?`,
        [attempts, used, row.id]
      );
      const left = rules.maxAttempts - attempts;
      return {
        problem: new AppError(400, used
          ? 'Too many wrong tries. Send a new code.'
          : `That code is not correct. ${left} ${left === 1 ? 'try' : 'tries'} left.`, { code: used ? 'Send a new code.' : 'Incorrect code.' }),
      };
    }

    await conn.query(
      `UPDATE registration_requests
          SET email_verified_at = NOW(), status = 'pending_review', email_code_hash = NULL
        WHERE id = ?`,
      [row.id]
    );
    await logAudit({
      actorUserId: null, action: 'registration.email_verified', entityType: 'registration_request', entityId: row.id,
      summary: `Email verified for sign-up ${row.id_number}; waiting for the registrar`, req,
    }, conn);

        // Check the details against the Registrar's records (result for the admin only).
    await matchRequest(conn, row.id, req);

    conn.afterCommit(() => sendMail({
      to: row.email,
      subject: 'We received your IskoolarLink sign-up',
      text: [
        `Hello ${row.first_name},`,
        '',
        'Your email is verified and your sign-up is now with the registrar for a one-time review.',
        `Sign-up type: ${TYPE_LABEL[row.request_type]} (${row.id_number})`,
        '',
        'You will get another email when it is decided. You can\'t sign in until then.',
        'If you did not sign up for IskoolarLink, reply to the registrar so the request can be rejected.',
      ].join('\n'),
    }));
    const [[updated]] = await conn.query('SELECT * FROM registration_requests WHERE id = ?', [row.id]);
    return { done: true, row: updated };
  });

  if (outcome.problem) throw outcome.problem;
  return progress(outcome.row, rules);
}

// ---------------------------------------------------------------- 3. resend
async function resend(requestId, req) {
  const rules = await getRules();
  const row = await withTransaction(async (conn) => {
    const locked = await lockedRequest(conn, requestId);
    if (locked.status !== 'email_unverified') throw new AppError(400, 'This email is already verified.');
    await issueCode(conn, locked, rules, req);
    return locked;
  });
  return progress(row, rules);
}

/** Where this browser's sign-up stands (for a page reload). */
async function status(requestId) {
  const rules = await getRules();
  const [[row]] = await pool.query('SELECT * FROM registration_requests WHERE id = ?', [requestId]);
  if (!row || row.status === 'expired') return null;
  return progress(row, rules);
}

module.exports = {
  TYPES,
  TYPE_LABEL,
  maskEmail,
  currentNotice,
  pageInfo,
  checkForm,
  start,
  verify,
  resend,
  status,
};