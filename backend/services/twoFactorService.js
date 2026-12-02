// backend/services/twoFactorService.js
// Two-factor authentication (2FA) for every account, admin and student.
//
// Step 1 (password) happens in authService. Step 2 lives here:
//   - a 6-digit code is emailed (and printed in the terminal);
//   - it expires, allows a limited number of wrong tries, and works once;
//   - sending a new code has a cooldown and a limit per 15 minutes;
//   - one-time recovery codes let a user in when email is unavailable.
// Codes are stored only as HMAC-SHA256 hashes, never as plain text.
// The rules come from system_settings (two_factor_* rows).

const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');

const WINDOW_MINUTES = 15; // window for "codes per 15 minutes"
// Recovery codes avoid look-alike characters (0/O, 1/I/L).
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ---------------------------------------------------------------- helpers
/** Keyed hash: without SESSION_SECRET a stolen table can't be checked offline. */
const hash = (value) => crypto.createHmac('sha256', env.sessionSecret).update(value).digest('hex');

/** Compares two hex hashes in constant time. */
function sameHash(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** "anitamargeliab@gmail.com" -> "a************@gmail.com" */
function maskEmail(email) {
  const [name, domain] = String(email).split('@');
  if (!domain) return '***';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(3, name.length - 1))}@${domain}`;
}

async function getRules() {
  const s = await getSettings([
    'two_factor_code_ttl_minutes',
    'two_factor_max_attempts',
    'two_factor_resend_cooldown_seconds',
    'two_factor_max_codes_per_window',
    'two_factor_pending_minutes',
    'two_factor_recovery_code_count',
  ]);
  return {
    ttlMinutes: s.two_factor_code_ttl_minutes || 5,
    maxAttempts: s.two_factor_max_attempts || 5,
    cooldownSeconds: s.two_factor_resend_cooldown_seconds || 60,
    maxCodesPerWindow: s.two_factor_max_codes_per_window || 5,
    pendingMinutes: s.two_factor_pending_minutes || 10,
    recoveryCount: s.two_factor_recovery_code_count || 10,
  };
}

const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function newRecoveryCode() {
  let raw = '';
  for (let i = 0; i < 10; i += 1) raw += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
/** Accepts "abcde-fghjk", "ABCDE FGHJK" or "abcdefghjk". */
const normalizeRecovery = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------------------------------------------------------------- codes
/**
 * Creates a new sign-in code for the user and emails it.
 * Enforces the resend cooldown and the per-15-minute limit; a new code
 * cancels the previous one.
 * @param {{id:number,email:string,displayName:string}} user
 * @returns {{ maskedEmail, expiresInMinutes, resendInSeconds }}
 */
async function sendCode(user, req) {
  const rules = await getRules();
  const code = newCode();

  await withTransaction(async (conn) => {
    // Lock the user row so two quick requests can't both pass the limits.
    await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);

    const [[last]] = await conn.query(
      `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age
         FROM two_factor_codes WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [user.id]
    );
    if (last && Number(last.age) < rules.cooldownSeconds) {
      const wait = rules.cooldownSeconds - Number(last.age);
      throw new AppError(429, `Please wait ${wait} seconds before requesting another code.`, { retryAfterSeconds: wait });
    }

    const [[window]] = await conn.query(
      `SELECT COUNT(*) AS sent,
              TIMESTAMPDIFF(SECOND, NOW(), MIN(created_at) + INTERVAL ? MINUTE) AS resetIn
         FROM two_factor_codes
        WHERE user_id = ? AND created_at > NOW() - INTERVAL ? MINUTE`,
      [WINDOW_MINUTES, user.id, WINDOW_MINUTES]
    );
    if (Number(window.sent) >= rules.maxCodesPerWindow) {
      const minutes = Math.max(1, Math.ceil(Number(window.resetIn) / 60));
      throw new AppError(429, `Too many codes were requested. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or use a recovery code.`,
        { retryAfterSeconds: Number(window.resetIn) });
    }

    // Only the newest code can be used.
    await conn.query(
      `UPDATE two_factor_codes SET cancelled_at = NOW()
        WHERE user_id = ? AND used_at IS NULL AND cancelled_at IS NULL`,
      [user.id]
    );
    await conn.query(
      `INSERT INTO two_factor_codes (user_id, code_hash, expires_at, ip_address)
       VALUES (?, ?, NOW() + INTERVAL ? MINUTE, ?)`,
      [user.id, hash(`${user.id}:${code}`), rules.ttlMinutes, req ? req.ip : null]
    );
    await logAudit({
      actorUserId: user.id, action: 'auth.2fa_code_sent', entityType: 'user', entityId: user.id,
      summary: `Sign-in code sent to ${maskEmail(user.email)}`, req,
    }, conn);

    // Email only after the code is saved.
    conn.afterCommit(() => sendMail({
      to: user.email,
      subject: `${code} is your IskoolarLink sign-in code`,
      text: [
        `Hello ${user.displayName},`,
        '',
        `Your IskoolarLink sign-in code is: ${code}`,
        '',
        `It expires in ${rules.ttlMinutes} minutes and works once.`,
        'Never share this code. IskoolarLink staff will never ask for it.',
        'If you did not try to sign in, change your password: someone may know it.',
      ].join('\n'),
    }));
  });

  return {
    maskedEmail: maskEmail(user.email),
    expiresInMinutes: rules.ttlMinutes,
    resendInSeconds: rules.cooldownSeconds,
  };
}

/**
 * Checks a 6-digit code. Resolves when correct; throws a clear AppError
 * otherwise. Wrong tries are counted; at the limit the code is cancelled.
 */
async function verifyCode(userId, code, req) {
  const rules = await getRules();
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) throw new AppError(400, 'Enter the 6-digit code from the email.');

  // Wrong tries must stay counted, so problems are returned (and the
  // transaction commits) instead of thrown inside it.
  const problem = await withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      `SELECT id, code_hash, attempts, (expires_at <= NOW()) AS expired
         FROM two_factor_codes
        WHERE user_id = ? AND used_at IS NULL AND cancelled_at IS NULL
        ORDER BY id DESC LIMIT 1
        FOR UPDATE`,
      [userId]
    );
    if (!row) return new AppError(410, 'This code is no longer valid. Request a new code.');
    if (Number(row.expired) === 1) {
      await conn.query('UPDATE two_factor_codes SET cancelled_at = NOW() WHERE id = ?', [row.id]);
      return new AppError(410, 'This code has expired. Request a new code.');
    }

    if (sameHash(row.code_hash, hash(`${userId}:${clean}`))) {
      await conn.query('UPDATE two_factor_codes SET used_at = NOW() WHERE id = ?', [row.id]);
      return null;
    }

    const attempts = Number(row.attempts) + 1;
    const left = rules.maxAttempts - attempts;
    await conn.query(
      `UPDATE two_factor_codes SET attempts = ?, cancelled_at = IF(? <= 0, NOW(), NULL) WHERE id = ?`,
      [attempts, left, row.id]
    );
    await logAudit({
      actorUserId: userId, action: 'auth.2fa_failed', entityType: 'user', entityId: userId,
      summary: `Wrong sign-in code (try ${attempts} of ${rules.maxAttempts})`, req,
    }, conn);
    return new AppError(left <= 0 ? 429 : 400, left <= 0
      ? 'Too many wrong tries. This code was cancelled. Request a new code.'
      : `That code is incorrect. ${left} ${left === 1 ? 'try' : 'tries'} left.`, { attemptsLeft: Math.max(0, left) });
  });
  if (problem) throw problem;
}

// ---------------------------------------------------------------- recovery codes
/** How many unused recovery codes the user has. */
async function recoveryStatus(userId) {
  const [[row]] = await pool.query(
    `SELECT SUM(used_at IS NULL) AS remaining, COUNT(*) AS total, MAX(created_at) AS createdAt
       FROM two_factor_recovery_codes WHERE user_id = ?`,
    [userId]
  );
  return { remaining: Number(row.remaining) || 0, total: Number(row.total) || 0, createdAt: row.createdAt };
}

/** Replaces the user's recovery codes with a new set; returns the plain codes ONCE. */
async function generateRecoveryCodes(userId, req) {
  const rules = await getRules();
  const codes = Array.from({ length: rules.recoveryCount }, newRecoveryCode);
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM two_factor_recovery_codes WHERE user_id = ?', [userId]);
    for (const c of codes) {
      await conn.query('INSERT INTO two_factor_recovery_codes (user_id, code_hash) VALUES (?, ?)',
        [userId, hash(`${userId}:${normalizeRecovery(c)}`)]);
    }
    await logAudit({
      actorUserId: userId, action: 'auth.2fa_recovery_generated', entityType: 'user', entityId: userId,
      summary: `Created a new set of ${codes.length} recovery codes`, req,
    }, conn);
  });
  return codes;
}

/** Uses one recovery code (works once) and emails a warning to the account. */
async function useRecoveryCode(user, input, req) {
  const value = normalizeRecovery(input);
  if (value.length !== 10) throw new AppError(400, 'Enter a recovery code like ABCDE-FGHJK.');
  const target = hash(`${user.id}:${value}`);

  let remaining = 0;
  const problem = await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      'SELECT id, code_hash FROM two_factor_recovery_codes WHERE user_id = ? AND used_at IS NULL FOR UPDATE',
      [user.id]
    );
    const match = rows.find((r) => sameHash(r.code_hash, target));
    if (!match) {
      await logAudit({
        actorUserId: user.id, action: 'auth.2fa_failed', entityType: 'user', entityId: user.id,
        summary: 'Wrong recovery code', req,
      }, conn);
      return new AppError(400, 'That recovery code is not valid or was already used.');
    }
    await conn.query('UPDATE two_factor_recovery_codes SET used_at = NOW() WHERE id = ?', [match.id]);
    remaining = rows.length - 1;
    // Cancel any pending emailed code.
    await conn.query(
      `UPDATE two_factor_codes SET cancelled_at = NOW()
        WHERE user_id = ? AND used_at IS NULL AND cancelled_at IS NULL`,
      [user.id]
    );
    await logAudit({
      actorUserId: user.id, action: 'auth.2fa_recovery_used', entityType: 'user', entityId: user.id,
      summary: `Signed in with a recovery code (${remaining} left)`, req,
    }, conn);
    conn.afterCommit(() => sendMail({
      to: user.email,
      subject: 'A recovery code was used to sign in to IskoolarLink',
      text: [
        `Hello ${user.displayName},`,
        '',
        'Someone signed in to your IskoolarLink account with one of your recovery codes.',
        `You have ${remaining} recovery code${remaining === 1 ? '' : 's'} left.`,
        '',
        'If this was you, no action is needed. You can create new codes in Settings.',
        'If it was not you, change your password right away and contact the registrar.',
      ].join('\n'),
    }));
    return null;
  });
  if (problem) throw problem;
  return { remaining };
}

/** Administrator: clears a user's recovery codes and pending sign-in codes. */
/**
 * Administrator: clears another user's recovery codes and pending sign-in
 * codes (for someone who lost both email access and their codes). At the
 * next sign-in they create a new set. The user is told by email.
 */
async function resetForUser(targetUserId, adminUserId, reason, req) {
  if (Number(targetUserId) === Number(adminUserId)) {
    throw new AppError(400, 'Use Settings → Two-factor authentication to change your own recovery codes.');
  }
  await withTransaction(async (conn) => {
    const [[user]] = await conn.query(
      'SELECT id, email, display_name, status FROM users WHERE id = ? FOR UPDATE',
      [targetUserId]
    );
    if (!user) throw new AppError(404, 'That account was not found.');
    if (user.status === 'invited') {
      throw new AppError(409, 'This person has not set up their account yet, so there is nothing to reset.');
    }
    await conn.query('DELETE FROM two_factor_recovery_codes WHERE user_id = ?', [targetUserId]);
    await conn.query(
      `UPDATE two_factor_codes SET cancelled_at = NOW()
        WHERE user_id = ? AND used_at IS NULL AND cancelled_at IS NULL`,
      [targetUserId]
    );
    await logAudit({
      actorUserId: adminUserId, action: 'auth.2fa_reset', entityType: 'user', entityId: targetUserId,
      summary: `Reset two-factor recovery codes of ${user.display_name}`,
      details: { reason }, req,
    }, conn);
    conn.afterCommit(() => sendMail({
      to: user.email,
      subject: 'Your IskoolarLink recovery codes were reset',
      text: [
        `Hello ${user.display_name},`,
        '',
        'An administrator reset the two-factor recovery codes of your IskoolarLink account.',
        'Your old recovery codes no longer work. Signing in still needs your password and the emailed code,',
        'and right after your next sign-in you will get a new set of recovery codes to save.',
        '',
        'If you did not ask for this, contact the registrar.',
      ].join('\n'),
    }));
  });
}

module.exports = {
  getRules,
  maskEmail,
  sendCode,
  verifyCode,
  recoveryStatus,
  generateRecoveryCodes,
  useRecoveryCode,
  resetForUser,
};