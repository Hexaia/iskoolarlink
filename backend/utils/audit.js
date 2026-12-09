// backend/utils/audit.js
// Writes one row to the audit_logs table: who did what, to which record,
// from which computer. These rows feed "Recent activities" on the admin
// dashboard and are the accountability trail for important actions.

const { pool } = require('../config/db');

/**
 * @param {object} entry
 *   actorUserId  - id of the user who did it (null for the system)
 *   action       - short code, e.g. 'auth.login', 'invitation.created'
 *   entityType   - e.g. 'user', 'invitation', 'application'
 *   entityId     - id of the affected record (optional)
 *   summary      - readable sentence for the activity feed (optional)
 *   details      - extra data as a plain object, stored as JSON (optional)
 *   req          - the Express request, to record IP and browser (optional)
 * @param {object} [db] - pass a transaction connection to log inside it;
 *                        defaults to the shared pool.
 */
async function logAudit(entry, db = pool) {
  const { actorUserId = null, action, entityType, entityId = null, summary = null, details = null, req } =
    entry;

  await db.query(
    `INSERT INTO audit_logs
       (actor_user_id, action, entity_type, entity_id, summary, details, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actorUserId,
      action,
      entityType,
      entityId,
      summary,
      details ? JSON.stringify(details) : null,
      req ? req.ip : null,
      req ? String(req.get('user-agent') || '').slice(0, 255) : null,
    ]
  );
}

// ---------------- "Before → After" rows for the Activity log ----------------
// Edits store details.changes = [{ label, before, after }], all plain text,
// so the Activity log (revision 9B) can show exactly what changed.
// Never pass passwords, codes or file contents to these helpers.

const YEAR_WORD = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year' };

/** Turns a stored value into the text shown in the log ('' = blank). */
function shown(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

/**
 * Compares two snapshots of the same record.
 * @param {Array} fields - [[key, label, format?], ...]; format turns a raw value into text
 * @param {object} before
 * @param {object} after
 * @returns {Array} [{ label, before, after }] for the fields that differ
 */
function diffFields(fields, before, after) {
  const rows = [];
  for (const [key, label, format] of fields) {
    const was = shown(format ? format(before ? before[key] : null) : before && before[key]);
    const now = shown(format ? format(after ? after[key] : null) : after && after[key]);
    if (was !== now) rows.push({ label, before: was, after: now });
  }
  return rows;
}

/** Common formats for diffFields. */
const fmt = {
  yesNo: (v) => (v === null || v === undefined ? '' : Number(v) === 1 || v === true ? 'Yes' : 'No'),
  year: (v) => (v ? YEAR_WORD[v] || `Year ${v}` : ''),
  number: (v) => (v === null || v === undefined || v === '' ? '' : String(Number(v))),
};

module.exports = { logAudit, diffFields, fmt };