// backend/services/signupMatchService.js
// Checks a sign-up against the Registrar's records, right after the
// person verifies their email (and again whenever an administrator asks).
//
//   continuing / returnee -> official_student_records (by student number),
//                            or their own closed IskoolarLink account
//   freshman              -> admission_records (by control number);
//                            only exam_result = 'passed' can be approved
//
// Rule agreed with the group: the NUMBER, LAST NAME and BIRTH DATE must
// all match. The first and middle names are compared too and shown to the
// administrator; a difference doesn't block approval but means the request
// must be reviewed individually (no bulk approval).
//
// Results (registration_requests.match_result):
//   matched    - number found, last name and birth date match
//   mismatch   - number found, but last name or birth date differ
//   not_found  - number not in the records
//   blocked    - must not be approved (e.g. exam not passed, graduated)
// The student is never told which field failed, so the form can't be used
// to guess someone else's details. Only administrators see the details.

const { logAudit } = require('../utils/audit');

/** "Peña-Cruz,  Ma. " -> "pena cruz ma": ignores accents, case, dots and dashes. */
function plain(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const same = (a, b) => plain(a) === plain(b);
const ymd = (value) => (value instanceof Date
  ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(value)
  : String(value || '').slice(0, 10));

// Plain-language meaning of each flag, for the administrator.
const FLAG_TEXT = {
  first_name_differs: 'First name is different from the records.',
  middle_name_differs: 'Middle name is different from the records.',
  exam_not_passed: 'The entrance exam result in the records is "Not passed".',
  record_graduated: 'The records say this student has graduated.',
  record_dismissed: 'The records say this student was dismissed.',
  continuing_but_on_leave: 'Signed up as continuing, but the records say "On leave / not enrolled" (a returnee?).',
  returnee_but_active: 'Signed up as a returnee, but the records say "Active".',
  returnee_confirm_readmission: 'Returnee: confirm the school\'s readmission is done before approving.',
  restores_account: 'A closed IskoolarLink account with this number will be restored instead of creating a new one.',
  account_active: 'This number already has an active IskoolarLink account.',
  from_account: 'Checked against the student\'s own IskoolarLink record (no official record found).',
};

/** Compares the typed details with one record. */
function compare(request, record) {
  const fields = {
    lastName: same(request.last_name, record.last_name),
    firstName: same(request.first_name, record.first_name),
    birthDate: ymd(request.birth_date) === ymd(record.birth_date),
  };
  if (request.middle_name && record.middle_name) fields.middleName = same(request.middle_name, record.middle_name);
  const flags = [];
  if (!fields.firstName) flags.push('first_name_differs');
  if (fields.middleName === false) flags.push('middle_name_differs');
  return { fields, flags, ok: fields.lastName && fields.birthDate };
}

/**
 * Matches one request (by id) and saves the result. Call inside a
 * transaction. Returns { result, details }.
 */
async function matchRequest(conn, requestId, req) {
  const [[request]] = await conn.query('SELECT * FROM registration_requests WHERE id = ? FOR UPDATE', [requestId]);
  if (!request) return null;

  let result = 'not_found';
  const details = { source: null, recordStatus: null, fields: null, flags: [] };
  let officialId = null;
  let admissionId = null;
  let existingUserId = null;

  if (request.request_type === 'freshman') {
    const [[record]] = await conn.query('SELECT * FROM admission_records WHERE admission_number = ?', [request.id_number]);
    if (record) {
      const c = compare(request, record);
      Object.assign(details, { source: 'admission', recordStatus: record.exam_result, fields: c.fields });
      details.flags.push(...c.flags);
      admissionId = record.id;
      result = c.ok ? 'matched' : 'mismatch';
      if (record.exam_result !== 'passed') {
        result = 'blocked';
        details.flags.push('exam_not_passed');
      }
    }
  } else {
    // Their own IskoolarLink account, if any (a returnee's closed account).
    const [[account]] = await conn.query(
      `SELECT s.user_id, s.is_archived, s.last_name, s.first_name, s.middle_name, s.birth_date, u.status
         FROM students s JOIN users u ON u.id = s.user_id
        WHERE s.student_number = ?`,
      [request.id_number]
    );
    const [[record]] = await conn.query('SELECT * FROM official_student_records WHERE student_number = ?', [request.id_number]);

    const against = record || (account && account.birth_date ? account : null);
    if (against) {
      const c = compare(request, against);
      Object.assign(details, { source: record ? 'official' : 'account', recordStatus: record ? record.record_status : null, fields: c.fields });
      details.flags.push(...c.flags);
      if (!record) details.flags.push('from_account');
      officialId = record ? record.id : null;
      result = c.ok ? 'matched' : 'mismatch';
    }

    if (record && record.record_status === 'graduated') { result = 'blocked'; details.flags.push('record_graduated'); }
    if (record && record.record_status === 'dismissed') { result = 'blocked'; details.flags.push('record_dismissed'); }
    if (record && request.request_type === 'continuing' && record.record_status === 'on_leave') details.flags.push('continuing_but_on_leave');
    if (record && request.request_type === 'returnee' && record.record_status === 'active') details.flags.push('returnee_but_active');
    if (request.request_type === 'returnee') details.flags.push('returnee_confirm_readmission');

    if (account) {
      const closed = Number(account.is_archived) === 1 || account.status === 'deactivated';
      if (closed) {
        existingUserId = account.user_id;
        details.flags.push('restores_account');
      } else {
        result = 'blocked';
        details.flags.push('account_active');
      }
    }
  }

  await conn.query(
    `UPDATE registration_requests
        SET match_result = ?, match_details = ?, official_record_id = ?, admission_record_id = ?, existing_user_id = ?
      WHERE id = ?`,
    [result, JSON.stringify(details), officialId, admissionId, existingUserId, request.id]
  );
  await logAudit({
    actorUserId: null, action: 'registration.matched', entityType: 'registration_request', entityId: request.id,
    summary: `Sign-up ${request.id_number} checked against records: ${result}`,
    details: { result, flags: details.flags },
    req,
  }, conn);
  return { result, details };
}

/** Readable lines for the administrator's review panel. */
function describe(details) {
  if (!details) return [];
  return (details.flags || []).map((flag) => FLAG_TEXT[flag] || flag);
}

module.exports = { plain, matchRequest, describe, FLAG_TEXT };