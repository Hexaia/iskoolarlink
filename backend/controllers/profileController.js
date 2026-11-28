// backend/controllers/profileController.js
// Web layer for the signed-in student's own profile.

const profileService = require('../services/profileService');

/** GET /api/student/profile */
async function show(req, res) {
  res.json({ ok: true, ...(await profileService.getMyProfile(req.user)) });
}

/** PATCH /api/student/profile  (contact details only) */
async function updateContact(req, res) {
  const result = await profileService.updateMyContact(req.user, req.body, req);
  res.json({ ok: true, ...result });
}

/** POST /api/student/profile/photo  (the image itself is the request body) */
async function uploadPhoto(req, res) {
  res.json({ ok: true, ...(await profileService.savePhoto(req.user, req.body, req)) });
}

/** DELETE /api/student/profile/photo */
async function removePhoto(req, res) {
  res.json({ ok: true, ...(await profileService.removePhoto(req.user, req)) });
}

/** GET /api/student/profile/photo */
async function photo(req, res) {
  const file = await profileService.getPhotoFile(req.user.studentId);
  res.set({
    'Content-Type': file.mime,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.sendFile(file.fullPath);
}

module.exports = { show, updateContact, uploadPhoto, removePhoto, photo };