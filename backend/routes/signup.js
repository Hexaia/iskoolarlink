// backend/routes/signup.js
// Student sign-up, mounted at /api/signup. Open to anyone (the person has
// no account yet). Every POST still needs the CSRF token, and each one has
// a limit per device on top of the limits inside signupService.
//   GET  /          page setup + this browser's sign-up, if any
//   POST /          start: form → request saved → code emailed
//   POST /verify    { code }
//   POST /resend    a new code
//   POST /restart   start over in this browser
//   POST /proof/open           { token } from the registrar's email link
//   GET  /proof                the same, after a page refresh
//   POST /proof/upload/:kind   the proof file (school_id, cor, proof_of_admission)

const express = require('express');
const { body, param } = require('express-validator');
const { rateLimit } = require('express-rate-limit');

const signupController = require('../controllers/signupController');
const AppError = require('../utils/AppError');
const { validate } = require('../middleware/validate');

const router = express.Router();

const limiter = (windowMinutes, limit, message, extra = {}) => rateLimit({
  windowMs: windowMinutes * 60 * 1000,
  limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  ...extra,
  handler: (req, res, next) => next(new AppError(429, message)),
});

// At most 10 sign-up forms per hour from one device.
const startLimiter = limiter(60, 10, 'Too many sign-up attempts from this device. Please wait an hour and try again.');
// At most 10 wrong codes per 15 minutes from one device (right codes don't count).
const codeLimiter = limiter(15, 10, 'Too many wrong codes from this device. Please wait 15 minutes and try again.',
  { skipSuccessfulRequests: true });
// At most 10 "send a new code" per hour from one device.
const resendLimiter = limiter(60, 10, 'Too many codes were requested from this device. Please wait an hour and try again.');

router.get('/', signupController.info);

// Detailed checks (formats, password rules, names, dates) are in
// signupService.checkForm; these only stop wrong types and huge values.
router.post('/', startLimiter, validate([
  body('requestType').isString().isLength({ max: 20 }).withMessage('Choose who you are.'),
  body('idNumber').isString().isLength({ max: 40 }).withMessage('Enter your number.'),
  body(['lastName', 'firstName']).isString().isLength({ max: 100 }).withMessage('Enter your name.'),
  body('middleName').optional({ values: 'null' }).isString().isLength({ max: 100 }),
  body('birthDate').isString().isLength({ max: 20 }).withMessage('Enter your birth date.'),
  body('email').isString().isLength({ max: 191 }).withMessage('Enter your email address.'),
  body(['password', 'confirmPassword']).isString().isLength({ max: 200 }).withMessage('Enter a password.'),
  body('agree').isBoolean({ strict: true }).withMessage('You must read and agree to the notice to sign up.'),
  body('noticeId').isInt({ min: 1 }).withMessage('Please reload the page.'),
]), signupController.start);

router.post('/verify', codeLimiter, validate([
  body('code').isString().trim().matches(/^\d{6}$/).withMessage('Enter the 6-digit code from the email.'),
]), signupController.verify);

router.post('/resend', resendLimiter, signupController.resend);
router.post('/restart', signupController.restart);

// Proof documents: at most 20 tries per hour from one device.
const proofLimiter = limiter(60, 20, 'Too many tries from this device. Please wait an hour and try again.');
router.post('/proof/open', proofLimiter, validate([
  body('token').isString().matches(/^[a-f0-9]{64}$/).withMessage('This upload link is invalid. Open it again from your email.'),
]), signupController.proofOpen);
router.get('/proof', signupController.proofInfo);
router.post('/proof/upload/:kind', proofLimiter, validate([
  param('kind').isIn(['school_id', 'cor', 'proof_of_admission']).withMessage('Choose which document this is.'),
]),
// The raw file, up to 25 MB; the service applies the real limit from Settings.
express.raw({ type: () => true, limit: '25mb' }), signupController.proofUpload);

module.exports = router;