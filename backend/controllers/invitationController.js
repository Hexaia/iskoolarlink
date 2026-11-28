// backend/controllers/invitationController.js
// Web layer for invitations. Public handlers are used by the
// accept-invitation page; admin handlers by User Management.

const invitationService = require('../services/invitationService');
const { SIGN_IN_PAGE } = require('./authController');

// ---------- public (no sign-in needed) ----------

/** POST /api/auth/invitations/check  { token } */
async function check(req, res) {
  const invitation = await invitationService.checkInvitation(req.body.token);
  res.json({ ok: true, invitation });
}

/** POST /api/auth/invitations/accept  { token, password, confirmPassword } */
async function accept(req, res) {
  const result = await invitationService.acceptInvitation(req.body.token, req.body.password, req);
  res.json({
    ok: true,
    message: 'Your account is active. You can now sign in.',
    studentNumber: result.studentNumber,
    redirectTo: `${SIGN_IN_PAGE}?activated=1${result.role === 'admin' ? '&portal=admin' : ''}`,
  });
}

// ---------- administrator only ----------

/** GET /api/admin/invitations */
async function list(req, res) {
  res.json({ ok: true, applicants: await invitationService.listInvitedApplicants() });
}

/** POST /api/admin/invitations  { role, firstName, middleName, lastName, email, studentNumber?, positionTitle? } */
async function create(req, res) {
  const result = await invitationService.createInvitation(req.body, req.user.id, req);
  res.status(201).json({ ok: true, invitation: result });
}

/** POST /api/admin/invitations/:userId/resend */
async function resend(req, res) {
  const result = await invitationService.resendInvitation(Number(req.params.userId), req.user.id, req);
  res.json({ ok: true, invitation: result });
}

/** POST /api/admin/invitations/:userId/revoke */
async function revoke(req, res) {
  await invitationService.revokeInvitation(Number(req.params.userId), req.user.id, req);
  res.json({ ok: true });
}

module.exports = { check, accept, list, create, resend, revoke };