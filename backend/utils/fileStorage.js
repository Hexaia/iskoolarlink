// backend/utils/fileStorage.js
// Saves and reads uploaded files (enrollment requirements).
//
// Safety rules:
//   - files live in storage/uploads, OUTSIDE the public frontend folder,
//     so nobody can open them by guessing a URL; they are only sent
//     through a route that checks who is asking
//   - the stored name is random (32 hex characters + extension); the
//     student's own file name is only kept in the database for display
//   - the file type is decided from the file's first bytes ("magic
//     numbers"), not from its name or the browser's claim, so a program
//     renamed to "photo.jpg" is refused

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'storage', 'uploads');

// The only file types accepted for requirements: PDF, JPG, PNG.
const TYPES = [
  { mime: 'application/pdf', ext: '.pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/jpeg', ext: '.jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mime: 'image/png',
    ext: '.png',
    test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
];

/** Returns { mime, ext } for a PDF/JPG/PNG buffer, or null for anything else. */
function detectType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  const type = TYPES.find((t) => t.test(buffer));
  return type ? { mime: type.mime, ext: type.ext } : null;
}

/** Writes the buffer under a new random name and returns that name. */
async function saveFile(buffer, ext) {
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  const storedName = `${crypto.randomBytes(16).toString('hex')}${ext}`;
  // "wx" = fail if the name somehow already exists, never overwrite.
  await fs.promises.writeFile(path.join(UPLOAD_DIR, storedName), buffer, { flag: 'wx' });
  return storedName;
}

/** Full path of a stored file. Only accepts names this module created. */
function filePath(storedName) {
  if (!/^[a-f0-9]{32}\.(pdf|jpg|png)$/.test(storedName)) throw new Error('Invalid stored file name');
  return path.join(UPLOAD_DIR, storedName);
}

/** Deletes a stored file; used to clean up when saving the database row fails. */
async function removeFile(storedName) {
  try {
    await fs.promises.unlink(filePath(storedName));
  } catch {
    // Already gone: nothing to clean up.
  }
}

/** Makes a student's file name safe to show and to send back in a header. */
function cleanOriginalName(name, ext) {
  const base = String(name || '')
    .replace(/[\\/]/g, '_')               // no folders
    .replace(/[^\p{L}\p{N} ._()-]/gu, '') // letters, numbers and a few symbols only
    .trim()
    .slice(0, 120);
  if (!base) return `document${ext}`;
  const lower = base.toLowerCase();
  const hasExt = lower.endsWith(ext) || (ext === '.jpg' && lower.endsWith('.jpeg'));
  return hasExt ? base : `${base}${ext}`;
}

module.exports = { detectType, saveFile, filePath, removeFile, cleanOriginalName, UPLOAD_DIR };