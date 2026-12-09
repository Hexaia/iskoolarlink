// backend/services/adminSettingsService.js
// Institution settings (A10), administrator only:
//   - Academic calendar: which term is current, its enrollment window and
//     status, and the default section capacity.
//   - Notifications: the two on/off switches.
//   - Institution details: names and the registrar's contact details.
// Every save is written to the audit log.

const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit, diffFields } = require('../utils/audit');
const { termLabel } = require('./portalService');

const INSTITUTION_KEYS = {
  universityName: 'campus_university_name',
  campusName: 'campus_name',
  registrarOfficeName: 'registrar_office_name',
  registrarEmail: 'registrar_email',
  registrarOfficeHours: 'registrar_office_hours',
};
const NOTIFICATION_KEYS = {
  notifyAdminsNewApplication: 'notify_admins_new_application',
  notifyStudentsStatusChange: 'notify_students_status_change',
};

async function readSettings(keys, db = pool) {
  const [rows] = await db.query(
    'SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN (?)',
    [keys]
  );
  return Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
}

async function writeSetting(conn, key, value, adminUserId) {
  const [result] = await conn.query(
    'UPDATE system_settings SET setting_value = ?, updated_by = ? WHERE setting_key = ?',
    [String(value), adminUserId, key]
  );
  if (result.affectedRows === 0) {
    throw new AppError(500, `The setting "${key}" is missing from the database. Re-run seed.sql.`);
  }
}

// What the Activity log shows for each card (before → after).
const STATUS_WORD = { open: 'Open', closed: 'Closed' };
const CALENDAR_LOG_FIELDS = [
  ['term', 'Current term'],
  ['enrollment_opens', 'Enrollment opens'], ['enrollment_closes', 'Enrollment closes'],
  ['enrollment_status', 'Enrollment status', (v) => STATUS_WORD[v] || v],
  ['default_section_capacity', 'Default section capacity'],
  ['irregular_max_units', 'Maximum units for irregular students', (v) => (v ? `${v} units` : 'No limit')],
];
const INSTITUTION_LABELS = {
  universityName: 'University name', campusName: 'Campus name', registrarOfficeName: 'Registrar’s office',
  registrarEmail: 'Registrar email', registrarOfficeHours: 'Office hours',
};
const NOTIFICATION_LABELS = {
  notifyAdminsNewApplication: 'Email administrators about new applications',
  notifyStudentsStatusChange: 'Notify students when their status changes',
};

/** The calendar values of one term, plus which term is current. */
async function calendarSnapshot(conn, termId) {
  const [[current]] = await conn.query('SELECT academic_year, semester FROM academic_terms WHERE is_current = 1');
  const [[term]] = await conn.query(
    `SELECT DATE_FORMAT(enrollment_opens, '%Y-%m-%d') AS enrollment_opens,
            DATE_FORMAT(enrollment_closes, '%Y-%m-%d') AS enrollment_closes, enrollment_status
       FROM academic_terms WHERE id = ?`,
    [termId]
  );
  const settings = await readSettings(['default_section_capacity', 'irregular_max_units'], conn);
  return { term: current ? termLabel(current) : '', ...(term || {}), ...settings };
}

/** Everything the Settings page shows. */
async function getSettingsPage() {
  const [terms] = await pool.query(
    `SELECT id, academic_year, semester, is_current AS isCurrent, enrollment_status AS enrollmentStatus,
            DATE_FORMAT(enrollment_opens, '%Y-%m-%d') AS enrollmentOpens,
            DATE_FORMAT(enrollment_closes, '%Y-%m-%d') AS enrollmentCloses
       FROM academic_terms
      ORDER BY academic_year DESC, FIELD(semester, 'midyear', 'second', 'first')`
  );
  const termList = terms.map((t) => ({
    id: t.id,
    academicYear: t.academic_year,
    semester: t.semester,
    label: termLabel(t),
    isCurrent: Number(t.isCurrent) === 1,
    enrollmentStatus: t.enrollmentStatus,
    enrollmentOpens: t.enrollmentOpens,
    enrollmentCloses: t.enrollmentCloses,
  }));

  // Year choices: every year that has a term, plus the year after the newest.
  const years = new Set(termList.map((t) => t.academicYear));
  const newest = [...years].sort().pop();
  const start = newest ? Number(newest.slice(0, 4)) + 1 : new Date().getFullYear();
  years.add(`${start}-${start + 1}`);

  const s = await readSettings([
    'default_section_capacity', 'irregular_max_units',
    ...Object.values(NOTIFICATION_KEYS), ...Object.values(INSTITUTION_KEYS),
  ]);

  return {
    terms: termList,
    currentTerm: termList.find((t) => t.isCurrent) || null,
    yearOptions: [...years].sort().reverse(),
    defaultSectionCapacity: Number(s.default_section_capacity) || 40,
    irregularMaxUnits: s.irregular_max_units || '', // blank = no limit (revision 7B)
    notifications: Object.fromEntries(
      Object.entries(NOTIFICATION_KEYS).map(([field, key]) => [field, s[key] === 'true'])
    ),
    institution: Object.fromEntries(
      Object.entries(INSTITUTION_KEYS).map(([field, key]) => [field, s[key] || ''])
    ),
  };
}

/**
 * Saves the Academic calendar card. Picking another year/semester makes
 * that term the current one (it is created if it does not exist yet).
 * Fields were checked by the route.
 */
async function updateCalendar(data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const [[before]] = await conn.query(
      'SELECT id, academic_year, semester FROM academic_terms WHERE is_current = 1 FOR UPDATE'
    );

    let [[term]] = await conn.query(
      'SELECT id, academic_year, semester FROM academic_terms WHERE academic_year = ? AND semester = ? FOR UPDATE',
      [data.academicYear, data.semester]
    );
    let created = false;
    if (!term) {
      const [result] = await conn.query(
        'INSERT INTO academic_terms (academic_year, semester, enrollment_status, is_current) VALUES (?, ?, \'closed\', 0)',
        [data.academicYear, data.semester]
      );
      term = { id: result.insertId, academic_year: data.academicYear, semester: data.semester };
      created = true;
    }

    const snapshotBefore = await calendarSnapshot(conn, term.id);
    const switched = !before || before.id !== term.id;
    if (switched) {
      // Only one term may be current (a unique index also enforces this).
      await conn.query('UPDATE academic_terms SET is_current = 0 WHERE is_current = 1');
    }
    await conn.query(
      `UPDATE academic_terms
          SET is_current = 1, enrollment_opens = ?, enrollment_closes = ?, enrollment_status = ?
        WHERE id = ?`,
      [data.enrollmentOpens || null, data.enrollmentCloses || null, data.enrollmentStatus, term.id]
    );
    await writeSetting(conn, 'default_section_capacity', data.defaultSectionCapacity, adminUserId);
    await writeSetting(conn, 'irregular_max_units', data.irregularMaxUnits || '', adminUserId);

    const label = termLabel(term);
    await logAudit(
      {
        actorUserId: adminUserId,
        action: switched ? 'settings.term_switched' : 'settings.calendar_updated',
        entityType: 'academic_term',
        entityId: term.id,
        summary: switched
          ? `Made ${label} the current term${before ? ` (was ${termLabel(before)})` : ''}`
          : `Updated the enrollment period for ${label}`,
        details: {
          changes: diffFields(CALENDAR_LOG_FIELDS, snapshotBefore, await calendarSnapshot(conn, term.id)),
          termCreated: created,
        },
        req,
      },
      conn
    );
    return { termId: term.id, label, switched, created };
  });
}

/** Saves the two notification switches. */
async function updateNotifications(data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const old = await readSettings(Object.values(NOTIFICATION_KEYS), conn);
    const changes = [];
    for (const [field, key] of Object.entries(NOTIFICATION_KEYS)) {
      const was = old[key] === 'true';
      if (was !== Boolean(data[field])) {
        changes.push({ label: NOTIFICATION_LABELS[field], before: was ? 'On' : 'Off', after: data[field] ? 'On' : 'Off' });
      }
      await writeSetting(conn, key, data[field] ? 'true' : 'false', adminUserId);
    }
    await logAudit(
      {
        actorUserId: adminUserId,
        action: 'settings.notifications_updated',
        entityType: 'settings',
        entityId: null,
        summary: 'Updated notification settings',
        details: { changes },
        req,
      },
      conn
    );
  });
}

/** Saves the Institution details card. */
async function updateInstitution(data, adminUserId, req) {
  return withTransaction(async (conn) => {
    const before = await readSettings(Object.values(INSTITUTION_KEYS), conn);
    const changed = [];
    const changes = [];
    for (const [field, key] of Object.entries(INSTITUTION_KEYS)) {
      if (before[key] !== data[field]) {
        await writeSetting(conn, key, data[field], adminUserId);
        changed.push(field);
        changes.push({ label: INSTITUTION_LABELS[field], before: before[key] || '', after: data[field] });
      }
    }
    if (changed.length) {
      await logAudit(
        {
          actorUserId: adminUserId,
          action: 'settings.institution_updated',
          entityType: 'settings',
          entityId: null,
          summary: 'Updated institution details',
          details: { changed, changes },
          req,
        },
        conn
      );
    }
    return { changed };
  });
}

module.exports = { getSettingsPage, updateCalendar, updateNotifications, updateInstitution };