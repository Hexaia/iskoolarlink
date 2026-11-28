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

module.exports = { logAudit };