// backend/services/profileService.js
// The signed-in student's own profile (S02 My profile):
//   - read their record (the same data the registrar sees)
//   - change their CONTACT details only; names, birth date and academic
//     details stay with the registrar (EDITPROFILE design)
//   - upload, view and remove a profile photo (JPG or PNG)

const fs = require('fs');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const fileStorage = require('../utils/fileStorage');
const { getSettings } = require('./settingsService');
const { getStudent } = require('./studentService');

/** Everything My profile shows. */
async function getMyProfile(user) {
  const data = await getStudent(user.studentId);
  const s = data.student;
  const [[photo]] = await pool.query('SELECT photo_path FROM students WHERE id = ?', [user.studentId]);
  const { profile_photo_max_size_mb: maxMb = 2, registrar_office_name: office } =
    await getSettings(['profile_photo_max_size_mb', 'registrar_office_name']);
  return {
    student: {
      studentNumber: s.studentNumber,
      firstName: s.firstName,
      middleName: s.middleName,
      lastName: s.lastName,
      birthDate: s.birthDate,
      gender: s.gender,
      email: s.email,
      contactNumber: s.contactNumber,
      homeAddress: s.homeAddress,
      emergencyName: s.emergencyName,
      emergencyRelationship: s.emergencyRelationship,
      emergencyNumber: s.emergencyNumber,
      departmentCode: s.departmentCode,
      departmentName: s.departmentName,
      programName: s.programName,
      yearLevel: s.yearLevel,
      hasPhoto: Boolean(photo && photo.photo_path),
    },
    currentTerm: data.currentTerm,
    currentStatus: data.currentStatus,
    photoMaxMb: maxMb,
    registrarOffice: office || 'Office of the Registrar',
  };
}

const CONTACT_FIELDS = [
  ['contactNumber', 'contact_number'],
  ['homeAddress', 'home_address'],
  ['emergencyName', 'emergency_contact_name'],
  ['emergencyRelationship', 'emergency_contact_relationship'],
  ['emergencyNumber', 'emergency_contact_number'],
];
const CONTACT_LABELS = {
  contactNumber: 'Contact number', homeAddress: 'Home address', emergencyName: 'Emergency contact',
  emergencyRelationship: 'Relationship', emergencyNumber: 'Emergency number',
};
/** Student action: update contact details. Fields were checked by the route. */
async function updateMyContact(user, data, req) {
  return withTransaction(async (conn) => {
    const [[current]] = await conn.query(
      `SELECT ${CONTACT_FIELDS.map(([, c]) => c).join(', ')} FROM students WHERE id = ? FOR UPDATE`,
      [user.studentId]
    );
    const changed = CONTACT_FIELDS.filter(([key, column]) => (current[column] || '') !== data[key]).map(([key]) => key);
    if (!changed.length) return { changed };

    await conn.query(
      `UPDATE students SET ${CONTACT_FIELDS.map(([, c]) => `${c} = ?`).join(', ')} WHERE id = ?`,
      [...CONTACT_FIELDS.map(([key]) => data[key]), user.studentId]
    );
    await logAudit(
      {
        actorUserId: user.id, action: 'profile.contact_updated', entityType: 'student', entityId: user.studentId,
        summary: `${user.displayName} updated their contact details`,
        details: {
          changed,
          changes: CONTACT_FIELDS.filter(([key]) => changed.includes(key))
            .map(([key, column]) => ({ label: CONTACT_LABELS[key], before: current[column] || '', after: data[key] || '' })),
        },
        req,
      },
      conn
    );
    return { changed };
  });
}

/** Student action: upload (or replace) the profile photo. */
async function savePhoto(user, buffer, req) {
  const { profile_photo_max_size_mb: maxMb = 2 } = await getSettings(['profile_photo_max_size_mb']);
  if (!buffer || buffer.length === 0) throw new AppError(400, 'The file is empty.');
  if (buffer.length > maxMb * 1024 * 1024) throw new AppError(413, `The photo is larger than ${maxMb} MB.`);
  const type = fileStorage.detectType(buffer);
  if (!type || type.mime === 'application/pdf') throw new AppError(415, 'Choose a JPG or PNG photo.');

  const storedName = await fileStorage.saveFile(buffer, type.ext);
  let oldName = null;
  try {
    await withTransaction(async (conn) => {
      const [[row]] = await conn.query('SELECT photo_path FROM students WHERE id = ? FOR UPDATE', [user.studentId]);
      oldName = row.photo_path;
      await conn.query('UPDATE students SET photo_path = ? WHERE id = ?', [storedName, user.studentId]);
      await logAudit(
        {
          actorUserId: user.id, action: oldName ? 'profile.photo_replaced' : 'profile.photo_uploaded',
          entityType: 'student', entityId: user.studentId,
          summary: `${user.displayName} ${oldName ? 'changed' : 'added'} their profile photo`, req,
        },
        conn
      );
    });
  } catch (error) {
    await fileStorage.removeFile(storedName);
    throw error;
  }
  if (oldName) await fileStorage.removeFile(oldName); // only after the new one is saved
  return { hasPhoto: true };
}

/** Student action: remove the profile photo. */
async function removePhoto(user, req) {
  let oldName = null;
  await withTransaction(async (conn) => {
    const [[row]] = await conn.query('SELECT photo_path FROM students WHERE id = ? FOR UPDATE', [user.studentId]);
    oldName = row.photo_path;
    if (!oldName) throw new AppError(404, 'There is no profile photo to remove.');
    await conn.query('UPDATE students SET photo_path = NULL WHERE id = ?', [user.studentId]);
    await logAudit(
      {
        actorUserId: user.id, action: 'profile.photo_removed', entityType: 'student', entityId: user.studentId,
        summary: `${user.displayName} removed their profile photo`, req,
      },
      conn
    );
  });
  await fileStorage.removeFile(oldName);
  return { hasPhoto: false };
}

/** Where the photo of a student is stored (used by the student AND the registrar). */
async function getPhotoFile(studentId) {
  const [[row]] = await pool.query('SELECT photo_path FROM students WHERE id = ?', [studentId]);
  if (!row || !row.photo_path) throw new AppError(404, 'No profile photo.');
  const fullPath = fileStorage.filePath(row.photo_path);
  if (!fs.existsSync(fullPath)) throw new AppError(404, 'No profile photo.');
  return { fullPath, mime: row.photo_path.endsWith('.png') ? 'image/png' : 'image/jpeg' };
}

module.exports = { getMyProfile, updateMyContact, savePhoto, removePhoto, getPhotoFile };