// backend/services/activityService.js
// Activity log (revision 9B), administrator only: every row of the
// audit_logs table, newest first, with who did it and, for edits, the
// "before → after" of each changed field (details.changes, written by
// the services through utils/audit.js).
//
// Sign-in events (logins, logouts, codes) are hidden unless the
// "Sign-in" category is picked, because they would bury everything else.

const { pool } = require('../config/db');

const PAGE_SIZE = 25;

// Category -> the action prefixes that belong to it.
const CATEGORIES = {
  accounts: { label: 'Accounts', prefixes: ['user.', 'invitation.', 'password.', 'preferences.'] },
  students: { label: 'Students', prefixes: ['student.', 'records.', 'profile.', 'registration.'] },
  enrollment: { label: 'Enrollment', prefixes: ['application.', 'document.'] },
  academics: { label: 'Academics', prefixes: ['department.', 'subject.', 'room.', 'section.', 'schedule.', 'grades.'] },
  system: { label: 'System', prefixes: ['settings.', 'agreement.', 'report.'] },
  signin: { label: 'Sign-in', prefixes: ['auth.', 'password_reset.'] },
};

function categoryOf(action) {
  for (const [key, category] of Object.entries(CATEGORIES)) {
    if (category.prefixes.some((prefix) => action.startsWith(prefix))) return key;
  }
  return 'other';
}

/** SQL for "the action starts with one of these prefixes". */
function prefixSql(prefixes, params) {
  params.push(...prefixes.map((p) => `${p}%`));
  return `(${prefixes.map(() => 'l.action LIKE ?').join(' OR ')})`;
}

/** "Chrome on Windows" from a browser's user-agent text (best effort). */
function browserName(agent) {
  if (!agent) return '';
  const browser = /Edg\//.test(agent) ? 'Edge'
    : /OPR\//.test(agent) ? 'Opera'
      : /Firefox\//.test(agent) ? 'Firefox'
        : /Chrome\//.test(agent) ? 'Chrome'
          : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  const system = /Android/.test(agent) ? 'Android'
    : /iPhone|iPad/.test(agent) ? 'iPhone/iPad'
      : /Windows/.test(agent) ? 'Windows'
        : /Mac OS X/.test(agent) ? 'Mac'
          : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

/** Only the parts of details that the page shows. Anything else stays out. */
function readDetails(raw) {
  let details = null;
  try {
    details = raw ? JSON.parse(raw) : null;
  } catch {
    details = null;
  }
  if (!details || typeof details !== 'object') return { changes: null, changedFields: null, notes: null, reason: null };
  const rows = Array.isArray(details.changes)
    ? details.changes.filter((c) => c && typeof c === 'object' && 'label' in c)
    : null;
  return {
    changes: rows && rows.length ? rows.map((c) => ({
      label: String(c.label), before: String(c.before ?? ''), after: String(c.after ?? ''),
    })) : null,
    // Older entries: only the names of the changed fields were kept.
    changedFields: Array.isArray(details.changed) && details.changed.length ? details.changed.map(String) : null,
    // Older department entries kept short sentences instead.
    notes: Array.isArray(details.changes) && details.changes.length && typeof details.changes[0] === 'string'
      ? details.changes.map(String) : null,
    reason: typeof details.reason === 'string' && details.reason.trim() ? details.reason.trim() : null,
  };
}

/**
 * One page of the log.
 * @param {object} filters - q, category, who ('admin'|'student'|'system'), from, to (YYYY-MM-DD), page
 */
async function listActivity({ q = '', category = '', who = '', from = '', to = '', page = 1 } = {}) {
  const where = [];
  const params = [];

  if (CATEGORIES[category]) {
    where.push(prefixSql(CATEGORIES[category].prefixes, params));
  } else {
    // "All": everything except sign-in events.
    where.push(`NOT ${prefixSql(CATEGORIES.signin.prefixes, params)}`);
  }
  if (who === 'admin' || who === 'student') {
    where.push('u.role = ?');
    params.push(who);
  } else if (who === 'system') {
    where.push('l.actor_user_id IS NULL');
  }
  const search = String(q).trim().replace(/\s+/g, ' ');
  if (search) {
    where.push('(l.summary LIKE ? OR u.display_name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (from) {
    where.push('l.created_at >= ?');
    params.push(`${from} 00:00:00`);
  }
  if (to) {
    where.push('l.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    params.push(to);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_user_id ${whereSql}`,
    params
  );
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);

  const [rows] = await pool.query(
    `SELECT l.id, l.action, l.entity_type AS entityType, l.entity_id AS entityId, l.summary, l.details,
            l.ip_address AS ipAddress, l.user_agent AS userAgent, l.created_at AS createdAt,
            u.display_name AS actorName, u.role AS actorRole, u.position_title AS actorTitle
       FROM audit_logs l
       LEFT JOIN users u ON u.id = l.actor_user_id
       ${whereSql}
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ? OFFSET ?`,
    [...params, PAGE_SIZE, (current - 1) * PAGE_SIZE]
  );

  return {
    entries: rows.map((r) => {
      const key = categoryOf(r.action);
      return {
        id: Number(r.id),
        action: r.action,
        category: key,
        categoryLabel: CATEGORIES[key] ? CATEGORIES[key].label : 'Other',
        summary: r.summary || r.action,
        createdAt: r.createdAt,
        actor: r.actorName
          ? { name: r.actorName, role: r.actorRole, title: r.actorRole === 'admin' ? r.actorTitle || 'Administrator' : 'Student' }
          : null,
        record: r.entityType ? { type: r.entityType, id: r.entityId === null ? null : Number(r.entityId) } : null,
        ipAddress: r.ipAddress || '',
        browser: browserName(r.userAgent),
        ...readDetails(r.details),
      };
    }),
    total: Number(total),
    page: current,
    pages,
    pageSize: PAGE_SIZE,
    categories: Object.entries(CATEGORIES).map(([value, c]) => ({ value, label: c.label })),
  };
}

module.exports = { listActivity, PAGE_SIZE };