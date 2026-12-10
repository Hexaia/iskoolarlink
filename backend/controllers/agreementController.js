// backend/controllers/agreementController.js
// Privacy Notice and User Agreement: what a signed-in person must accept
// (at every sign-in), what they accepted, and (administrators) publishing
// new versions.

const agreementService = require('../services/agreementService');
const { nextPageAfterSignIn } = require('./authController');

const saveSession = (req) =>
  new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

/** Has this sign-in already confirmed the current documents? */
const confirmedThisSignIn = (req) => req.session.agreementsConfirmed === true;

/**
 * GET /api/agreements/pending - what to accept now: every current document
 * at sign-in (asked each time), afterwards only a new version not accepted yet.
 */
async function pending(req, res) {
  const documents = confirmedThisSignIn(req)
    ? (await agreementService.pendingFor(req.user.id, req.user.role)).map((d) => ({ ...d, alreadyAccepted: false }))
    : await agreementService.currentFor(req.user.id, req.user.role);
  res.json({ ok: true, documents, user: { displayName: req.user.displayName, role: req.user.role } });
}

/** POST /api/agreements/accept  { documentIds: [..] } */
async function accept(req, res) {
  await agreementService.accept(req.user, req.body.documentIds, req, { everySignIn: !confirmedThisSignIn(req) });
  req.session.agreementsConfirmed = true;
  await saveSession(req);
  res.json({ ok: true, redirectTo: await nextPageAfterSignIn(req.user, { confirmed: true }) });
}

/** GET /api/agreements/mine - Settings card. */
async function mine(req, res) {
  res.json({ ok: true, ...(await agreementService.mine(req.user.id, req.user.role)) });
}

/** GET /api/agreements/documents/:documentId */
async function document(req, res) {
  res.json({ ok: true, document: await agreementService.getDocument(Number(req.params.documentId), req.user) });
}

/** GET /api/admin/agreements - the four documents and their status. */
async function overview(req, res) {
  res.json({ ok: true, ...(await agreementService.overview()) });
}

/** POST /api/admin/agreements - publish a new version. */
async function publish(req, res) {
  const document = await agreementService.publish(req.body, req.user.id, req);
  res.status(201).json({ ok: true, document });
}

/** PUT /api/admin/agreements/contact  { privacyContact } */
async function setContact(req, res) {
  const privacyContact = await agreementService.setPrivacyContact(req.body.privacyContact, req.user.id, req);
  res.json({ ok: true, privacyContact });
}

module.exports = { pending, accept, mine, document, overview, publish, setContact };