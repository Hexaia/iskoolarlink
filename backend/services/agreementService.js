// backend/services/agreementService.js
// The "User Agreement and Data Privacy Notice": one document per role
// (students, administrators), each in versions.
//
// The WORDING of every document is supplied by the school and published
// by an administrator; this service only stores versions, shows the
// current one to each role, and records who acknowledged which version.
// Published documents and acceptances can't be changed (database triggers).
//
// "Current" = the newest published version of each document for a role.
// A signed-in person with a current document not yet accepted is held on
// the Agreements page (see middleware/auth.js) until they accept.
// The current document is also shown again at EVERY sign-in (both roles):
// the first acceptance of a version is the permanent record (it can't be
// changed), and each later confirmation is written to the activity log.

const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { getSettings } = require('./settingsService');

// One combined document per role. ('privacy_notice' and 'user_agreement'
// are earlier separate documents: kept as records, no longer used.)
const DOC_TYPE = 'combined';
const AUDIENCES = ['student', 'admin'];
const DOC_LABEL = {
  combined: 'User Agreement and Data Privacy Notice',
  privacy_notice: 'Privacy Notice',
  user_agreement: 'User Agreement',
};
const AUDIENCE_LABEL = { student: 'Students', admin: 'Administrators' };

// A DATE column arrives as a JS Date at midnight Manila time: give it back as "YYYY-MM-DD".
const ymd = (value) => (value instanceof Date
  ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(value)
  : value);

const hashOf = (title, body) => crypto.createHash('sha256').update(`${title}\n\n${body}`, 'utf8').digest('hex');

function toDocument(row, withBody = false) {
  const doc = {
    id: row.id,
    docType: row.doc_type,
    audience: row.audience,
    label: DOC_LABEL[row.doc_type],
    versionLabel: row.version_label,
    title: row.title,
    effectiveDate: ymd(row.effective_date),
    approvalNote: row.approval_note,
    contentHash: row.content_hash,
    publishedAt: row.published_at,
    publishedBy: row.published_by_name || null,
  };
  if (withBody) doc.body = row.body;
  return doc;
}

// The newest combined version for a role (audience).
const CURRENT_IDS = `SELECT MAX(id) AS id FROM legal_documents WHERE audience = ? AND doc_type = '${DOC_TYPE}'`;

/** Current documents for a role that this person has not accepted yet. */
async function pendingFor(userId, role, db = pool) {
  const [rows] = await db.query(
    `SELECT d.*
       FROM legal_documents d
       LEFT JOIN agreement_acceptances a ON a.document_id = d.id AND a.user_id = ?
      WHERE d.id IN (${CURRENT_IDS}) AND a.id IS NULL`,
    [userId, role]
  );
  return rows.map((r) => toDocument(r, true));
}

/** Fast yes/no for every request (middleware/auth.js). */
async function hasPending(userId, role) {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS pending
       FROM legal_documents d
       LEFT JOIN agreement_acceptances a ON a.document_id = d.id AND a.user_id = ?
      WHERE d.id IN (${CURRENT_IDS}) AND a.id IS NULL`,
    [userId, role]
  );
  return Number(row.pending) > 0;
}

/**
 * Every current document for a role, accepted before or not (shown at
 * each sign-in). alreadyAccepted tells the page to say "confirm again".
 */
async function currentFor(userId, role, db = pool) {
  const [rows] = await db.query(
    `SELECT d.*, (a.id IS NOT NULL) AS already_accepted
       FROM legal_documents d
       LEFT JOIN agreement_acceptances a ON a.document_id = d.id AND a.user_id = ?
      WHERE d.id IN (${CURRENT_IDS})`,
    [userId, role]
  );
  return rows.map((r) => ({ ...toDocument(r, true), alreadyAccepted: Number(r.already_accepted) === 1 }));
}

/** Is there a published document for this role at all? */
async function hasCurrent(role) {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS n FROM legal_documents WHERE id IN (${CURRENT_IDS})`,
    [role]
  );
  return Number(row.n) > 0;
}

/**
 * Records that the person accepted exactly the documents shown to them.
 * documentIds must be the full set (no more, no less).
 *   everySignIn: true  -> the sign-in confirmation: all current documents.
 *     A version accepted before keeps its first (permanent) record; this
 *     confirmation goes to the activity log.
 *   everySignIn: false -> only documents not accepted yet (a new version).
 */
async function accept(user, documentIds, req, { everySignIn = false } = {}) {
  const wanted = [...new Set((documentIds || []).map(Number))].sort((a, b) => a - b);
  await withTransaction(async (conn) => {
    const shown = everySignIn
      ? await currentFor(user.id, user.role, conn)
      : (await pendingFor(user.id, user.role, conn)).map((d) => ({ ...d, alreadyAccepted: false }));
    const expected = shown.map((d) => d.id).sort((a, b) => a - b);
    if (!expected.length) return; // nothing to accept (already done)
    if (wanted.length !== expected.length || wanted.some((id, i) => id !== expected[i])) {
      throw new AppError(409, 'The documents changed while you were reading. Please reload the page and review them again.');
    }
    const userAgent = String((req && req.get('user-agent')) || '').slice(0, 255) || null;
    const firstTime = shown.filter((d) => !d.alreadyAccepted);
    for (const doc of firstTime) {
      await conn.query(
        `INSERT INTO agreement_acceptances (user_id, document_id, content_hash, ip_address, user_agent)
         VALUES (?, ?, ?, ?, ?)`,
        [user.id, doc.id, doc.contentHash, req ? req.ip : null, userAgent]
      );
    }
    const names = shown.map((d) => `${d.label} ${d.versionLabel}`).join(' and ');
    await logAudit({
      actorUserId: user.id,
      action: firstTime.length ? 'agreement.accepted' : 'agreement.confirmed',
      entityType: 'user', entityId: user.id,
      summary: firstTime.length ? `Accepted ${names}` : `Confirmed ${names} at sign-in`,
      details: { documents: shown.map((d) => ({ id: d.id, version: d.versionLabel, hash: d.contentHash })) },
      req,
    }, conn);
  });
}

/** Settings card: what this person accepted, plus the current documents. */
async function mine(userId, role) {
  const [accepted] = await pool.query(
    `SELECT a.accepted_at, a.content_hash AS accepted_hash, d.*
       FROM agreement_acceptances a
       JOIN legal_documents d ON d.id = a.document_id
      WHERE a.user_id = ?
      ORDER BY a.accepted_at DESC`,
    [userId]
  );
  const [current] = await pool.query(`SELECT * FROM legal_documents WHERE id IN (${CURRENT_IDS})`, [role]);
  const settings = await getSettings(['privacy_contact']);
  return {
    accepted: accepted.map((r) => ({ ...toDocument(r), acceptedAt: r.accepted_at })),
    current: current.map((r) => toDocument(r)),
    privacyContact: settings.privacy_contact || null,
  };
}

/** One document's full text. People see their own role's documents; admins see all. */
async function getDocument(id, viewer) {
  const [[row]] = await pool.query('SELECT * FROM legal_documents WHERE id = ?', [id]);
  if (!row || (viewer.role !== 'admin' && row.audience !== viewer.role)) {
    throw new AppError(404, 'That document was not found.');
  }
  return toDocument(row, true);
}

// ---------------------------------------------------------------- admin
/** Overview of the 2 documents (students, administrators): current version, history, acceptance. */
async function overview() {
  const [rows] = await pool.query(
    `SELECT d.*, u.display_name AS published_by_name
       FROM legal_documents d
       JOIN users u ON u.id = d.published_by
      WHERE d.doc_type = ?
      ORDER BY d.id DESC`,
    [DOC_TYPE]
  );
  const [active] = await pool.query(
    `SELECT role, COUNT(*) AS n FROM users WHERE status = 'active' GROUP BY role`
  );
  const activeBy = Object.fromEntries(active.map((r) => [r.role, Number(r.n)]));
  const [counts] = await pool.query(
    `SELECT a.document_id, COUNT(*) AS n
       FROM agreement_acceptances a
       JOIN users u ON u.id = a.user_id AND u.status = 'active'
      GROUP BY a.document_id`
  );
  const acceptedBy = Object.fromEntries(counts.map((r) => [r.document_id, Number(r.n)]));
  const settings = await getSettings(['privacy_contact']);

  const slots = AUDIENCES.map((audience) => {
    const versions = rows.filter((r) => r.audience === audience);
    const current = versions[0] || null;
    return {
      audience,
      audienceLabel: AUDIENCE_LABEL[audience],
      docType: DOC_TYPE,
      label: DOC_LABEL[DOC_TYPE],
      current: current ? {
        ...toDocument(current),
        accepted: acceptedBy[current.id] || 0,
        activeUsers: activeBy[audience] || 0,
      } : null,
      history: versions.slice(1).map((r) => toDocument(r)),
    };
  });
  return {
    slots,
    missing: slots.filter((s) => !s.current).map((s) => `${s.label} for ${s.audienceLabel.toLowerCase()}`),
    privacyContact: settings.privacy_contact || null,
  };
}

/** Publishes a new version for a role. It becomes current at once and can't be edited. */
async function publish(input, adminUserId, req) {
  input = { ...input, docType: DOC_TYPE }; // always the combined document
  const title = String(input.title).trim();
  const body = String(input.body).replace(/\r\n/g, '\n').trim();
  const versionLabel = String(input.versionLabel).trim();
  const contentHash = hashOf(title, body);

  const [[same]] = await pool.query(
    'SELECT id FROM legal_documents WHERE doc_type = ? AND audience = ? AND version_label = ?',
    [input.docType, input.audience, versionLabel]
  );
  if (same) {
    throw new AppError(409, 'That version label is already used for this document. Use a new label, such as 2026-2.',
      { versionLabel: 'Already used for this document.' });
  }

  let id;
  await withTransaction(async (conn) => {
    const [result] = await conn.query(
      `INSERT INTO legal_documents
         (doc_type, audience, version_label, title, body, effective_date, approval_note, content_hash, published_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.docType, input.audience, versionLabel, title, body, input.effectiveDate,
        String(input.approvalNote).trim(), contentHash, adminUserId]
    );
    id = result.insertId;
    await logAudit({
      actorUserId: adminUserId, action: 'agreement.published', entityType: 'legal_document', entityId: id,
      summary: `Published ${DOC_LABEL[input.docType]} for ${AUDIENCE_LABEL[input.audience].toLowerCase()}, version ${versionLabel}`,
      details: { contentHash, approvalNote: String(input.approvalNote).trim() },
      req,
    }, conn);
  });
  return getDocument(id, { role: 'admin' });
}

/** Saves the privacy contact shown to users (supplied by the school). */
async function setPrivacyContact(value, adminUserId, req) {
  const contact = String(value || '').trim();
  const [[old]] = await pool.query("SELECT setting_value FROM system_settings WHERE setting_key = 'privacy_contact'");
  const was = old && old.setting_value ? String(old.setting_value).trim() : '';
  await pool.query('UPDATE system_settings SET setting_value = ?, updated_by = ? WHERE setting_key = ?',
    [contact, adminUserId, 'privacy_contact']);
  await logAudit({
    actorUserId: adminUserId, action: 'agreement.contact_updated', entityType: 'setting', entityId: null,
    summary: contact ? `Privacy contact set to "${contact}"` : 'Privacy contact cleared',
    details: { changes: was === contact ? [] : [{ label: 'Privacy contact', before: was, after: contact }] },
    req,
  });
  return contact;
}

/** One person's acceptance records (User Management). */
async function acceptancesOf(userId) {
  const [rows] = await pool.query(
    `SELECT a.accepted_at, d.*
       FROM agreement_acceptances a
       JOIN legal_documents d ON d.id = a.document_id
      WHERE a.user_id = ?
      ORDER BY a.accepted_at DESC`,
    [userId]
  );
  return rows.map((r) => ({ ...toDocument(r), acceptedAt: r.accepted_at }));
}

module.exports = {
  AUDIENCES,
  pendingFor,
  hasPending,
  currentFor,
  hasCurrent,
  accept,
  mine,
  getDocument,
  overview,
  publish,
  setPrivacyContact,
  acceptancesOf,
};