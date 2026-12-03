// backend/services/signupProofService.js
// Proof documents for sign-ups that could NOT be matched to the official
// records (the only time a document is needed):
//
//   1. requestProof  - the registrar asks for proof; the student gets a
//                      private upload link by email (valid a few days)
//   2. open / info   - the upload page checks the link
//   3. upload        - the student uploads ONE file per kind (PDF/JPG/PNG);
//                      uploading again replaces the earlier file
//   4. the registrar opens the file and approves or rejects
//   5. purgeOld      - files are deleted some days after the decision
//
// The link token is random and only its SHA-256 hash is stored. Files go
// to storage/uploads (not public) with random names, and the type is
// checked from the file's first bytes, like enrollment requirements.

const fs = require('fs');
const { pool, withTransaction } = require('../config/db');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { generateToken, hashToken } = require('../utils/security');
const fileStorage = require('../utils/fileStorage');
const { getSettings } = require('./settingsService');
const { sendMail } = require('./mailService');
const { TYPE_LABEL } = require('./signupService');

const KIND_LABEL = {
  school_id: 'School ID',
  cor: 'Certificate of Registration (COR)',
  proof_of_admission: 'Proof of admission (notice of admission or exam result)',
};
const KINDS_FOR = {
  continuing: ['school_id', 'cor'],
  returnee: ['school_id', 'cor'],
  freshman: ['proof_of_admission'],
};
const INVALID_LINK = 'This upload link is invalid or has expired. Please contact the registrar for a new one.';

// ------------------------------------------------------------ 1. ask
/** The registrar asks the student for proof (only when records don't match). */
async function requestProof(id, note, adminUserId, req) {
  const { registration_proof_link_days: days = 7 } = await getSettings(['registration_proof_link_days']);
  const token = generateToken();

  const row = await withTransaction(async (conn) => {
    const [[r]] = await conn.query('SELECT * FROM registration_requests WHERE id = ? FOR UPDATE', [id]);
    if (!r || !r.email_verified_at) throw new AppError(404, 'That sign-up request was not found.');
    if (!['pending_review', 'needs_documents'].includes(r.status)) throw new AppError(409, `This request was already ${r.status}.`);
    if (r.match_result === 'matched') {
      throw new AppError(409, 'This sign-up already matches the records, so no document is needed. Approve it instead.');
    }
    if (r.match_result === 'blocked') {
      throw new AppError(409, 'This sign-up can\'t be approved (see the notes), so asking for a document won\'t help. Reject it with a reason.');
    }
    await conn.query(
      `UPDATE registration_requests
          SET status = 'needs_documents', proof_requested_at = NOW(), proof_note = ?,
              proof_token_hash = ?, proof_token_expires_at = NOW() + INTERVAL ? DAY
        WHERE id = ?`,
      [note || null, hashToken(token), days, r.id]
    );
    await logAudit({
      actorUserId: adminUserId, action: 'registration.proof_requested', entityType: 'registration_request', entityId: r.id,
      summary: `Asked ${r.first_name} ${r.last_name} (${r.id_number}) for a proof document`,
      details: { note: note || null },
      req,
    }, conn);
    return r;
  });

  const kinds = KINDS_FOR[row.request_type].map((k) => `  - ${KIND_LABEL[k]}`);
  await sendMail({
    to: row.email,
    subject: 'The registrar needs a document for your IskoolarLink sign-up',
    text: [
      `Hello ${row.first_name},`,
      '',
      'The registrar could not confirm your sign-up from the school records alone.',
      'Please upload ONE clear photo or scan of:',
      ...kinds,
      '',
      ...(note ? [`Note from the registrar: ${note}`, ''] : []),
      `Upload it here (the link is private and works for ${days} days):`,
      `${env.appBaseUrl}/pages/auth/signup-proof.html#token=${token}`,
      '',
      'Accepted files: PDF, JPG or PNG. Do not share this link.',
      'If you did not sign up for IskoolarLink, ignore this email.',
    ].join('\n'),
  });
  return { status: 'needs_documents' };
}

// ------------------------------------------------------------ 2. the link
// The page sends the token from the email link ONCE (open); the session
// then keeps only its hash, so the token never travels in other requests.

async function findByHash(hash, conn = pool, lock = false) {
  if (!/^[a-f0-9]{64}$/.test(String(hash || ''))) throw new AppError(400, INVALID_LINK);
  const [[row]] = await conn.query(
    `SELECT *, proof_token_expires_at > NOW() AS link_live
       FROM registration_requests WHERE proof_token_hash = ? ${lock ? 'FOR UPDATE' : ''}`,
    [hash]
  );
  if (!row || row.status !== 'needs_documents' || !Number(row.link_live)) throw new AppError(400, INVALID_LINK);
  return row;
}

async function documentsOf(requestId, db = pool) {
  const [rows] = await db.query(
    `SELECT id, doc_kind, original_name, mime_type, size_bytes, uploaded_at
       FROM registration_documents WHERE request_id = ? AND deleted_at IS NULL ORDER BY uploaded_at`,
    [requestId]
  );
  return rows.map((d) => ({
    id: d.id, kind: d.doc_kind, kindLabel: KIND_LABEL[d.doc_kind], name: d.original_name,
    mime: d.mime_type, size: d.size_bytes, uploadedAt: d.uploaded_at,
  }));
}

/** What the upload page shows, for the link whose hash is in the session. */
async function info(hash) {
  const row = await findByHash(hash);
  const { max_upload_size_mb: maxMb = 10 } = await getSettings(['max_upload_size_mb']);
  return {
    firstName: row.first_name,
    typeLabel: TYPE_LABEL[row.request_type],
    note: row.proof_note,
    kinds: KINDS_FOR[row.request_type].map((k) => ({ value: k, label: KIND_LABEL[k] })),
    maxMb,
    expiresAt: row.proof_token_expires_at,
    uploaded: (await documentsOf(row.id)).map(({ kind, kindLabel, name, uploadedAt }) => ({ kind, kindLabel, name, uploadedAt })),
  };
}

/** Checks the token from the email link. Returns { hash, info }. */
async function open(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw new AppError(400, INVALID_LINK);
  const hash = hashToken(token);
  return { hash, info: await info(hash) };
}

// ------------------------------------------------------------ 3. upload
async function upload(hash, kind, buffer, originalName, req) {
  const { max_upload_size_mb: maxMb = 10 } = await getSettings(['max_upload_size_mb']);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new AppError(400, 'Choose a file to upload.');
  if (buffer.length > maxMb * 1024 * 1024) throw new AppError(413, `The file is larger than ${maxMb} MB.`);
  const type = fileStorage.detectType(buffer);
  if (!type) throw new AppError(415, 'Only PDF, JPG or PNG files are accepted.');

  // Check the link before saving anything.
  const first = await findByHash(hash);
  if (!KINDS_FOR[first.request_type].includes(kind)) throw new AppError(400, 'Choose which document this is.');

  const storedName = await fileStorage.saveFile(buffer, type.ext);
  const replaced = [];
  try {
    await withTransaction(async (conn) => {
      const row = await findByHash(hash, conn, true);
      const [old] = await conn.query(
        'SELECT id, stored_name FROM registration_documents WHERE request_id = ? AND doc_kind = ? AND deleted_at IS NULL',
        [row.id, kind]
      );
      if (old.length) {
        await conn.query('UPDATE registration_documents SET deleted_at = NOW() WHERE id IN (?)', [old.map((o) => o.id)]);
        replaced.push(...old.map((o) => o.stored_name));
      }
      await conn.query(
        `INSERT INTO registration_documents (request_id, doc_kind, original_name, stored_name, mime_type, size_bytes)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [row.id, kind, fileStorage.cleanOriginalName(originalName, type.ext), storedName, type.mime, buffer.length]
      );
      await logAudit({
        actorUserId: null, action: 'registration.proof_uploaded', entityType: 'registration_request', entityId: row.id,
        summary: `${row.first_name} ${row.last_name} uploaded proof: ${KIND_LABEL[kind]}`, req,
      }, conn);
    });
  } catch (error) {
    await fileStorage.removeFile(storedName); // the row wasn't saved
    throw error;
  }
  for (const name of replaced) await fileStorage.removeFile(name);
  return info(hash);
}

// ------------------------------------------------------------ 4. registrar
/** One uploaded file, for an administrator. */
async function adminFile(requestId, documentId) {
  const [[doc]] = await pool.query(
    `SELECT stored_name, original_name, mime_type FROM registration_documents
      WHERE id = ? AND request_id = ? AND deleted_at IS NULL`,
    [documentId, requestId]
  );
  if (!doc) throw new AppError(404, 'File not found.');
  const fullPath = fileStorage.filePath(doc.stored_name);
  if (!fs.existsSync(fullPath)) throw new AppError(404, 'File not found.');
  return { fullPath, name: doc.original_name, mime: doc.mime_type };
}

// ------------------------------------------------------------ 5. clean-up
/** Deletes proof files of requests decided more than N days ago. */
async function purgeOld() {
  const { registration_retention_days: days = 30 } = await getSettings(['registration_retention_days']);
  const [rows] = await pool.query(
    `SELECT d.id, d.stored_name
       FROM registration_documents d JOIN registration_requests r ON r.id = d.request_id
      WHERE d.deleted_at IS NULL AND r.status IN ('approved','rejected','expired')
        AND r.decided_at < NOW() - INTERVAL ? DAY`,
    [days]
  );
  for (const d of rows) {
    await fileStorage.removeFile(d.stored_name);
    await pool.query('UPDATE registration_documents SET deleted_at = NOW() WHERE id = ?', [d.id]);
  }
  if (rows.length) {
    await logAudit({
      actorUserId: null, action: 'registration.proof_deleted', entityType: 'registration_document', entityId: null,
      summary: `Deleted ${rows.length} sign-up proof file${rows.length === 1 ? '' : 's'} after ${days} days`,
    });
  }
  return rows.length;
}

module.exports = { KIND_LABEL, requestProof, open, info, upload, documentsOf, adminFile, purgeOld };