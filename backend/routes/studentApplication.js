// backend/routes/studentApplication.js
// The signed-in student's enrollment application,
// mounted at /api/student/application.

const express = require('express');
const { body, param } = require('express-validator');

const applicationController = require('../controllers/applicationController');
const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

// Every route below: signed in AND a student.
router.use(requireAuth, requireRole('student'));

const NAME = /^[\p{L} .'-]+$/u;           // letters, spaces, dots, apostrophes, dashes
const PHONE = /^[+0-9][0-9 ()-]{6,19}$/;  // e.g. +63 917 555 0142 or 0917-555-0142

const name = (field, label, required = true) => {
  const start = required ? body(field) : body(field).optional({ values: 'falsy' });
  const chain = start.isString().withMessage(`${label} is required.`).trim();
  return (required ? chain.notEmpty().withMessage(`${label} is required.`) : chain)
    .isLength({ max: 80 }).withMessage(`${label} is too long.`)
    .matches(NAME).withMessage(`${label} can only contain letters, spaces, dots, apostrophes and dashes.`);
};

const yearsAgo = (years) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return d.toISOString().slice(0, 10);
};

const STEP_RULES = {
  1: [
    name('firstName', 'First name'),
    name('middleName', 'Middle name', false),
    name('lastName', 'Last name'),
    body('birthDate').isISO8601({ strict: true }).withMessage('Enter your date of birth.')
      .custom((v) => v <= yearsAgo(10) && v >= yearsAgo(100)).withMessage('Check your date of birth.'),
    body('gender').isIn(['Female', 'Male', 'Prefer not to say']).withMessage('Choose an option.'),
    body('contactNumber').isString().trim().matches(PHONE).withMessage('Enter a valid contact number, e.g. +63 917 555 0142.'),
    body('email').isString().trim().isEmail().withMessage('Enter a valid email address.')
      .isLength({ max: 191 }).withMessage('That email is too long.'),
    body('homeAddress').isString().trim().isLength({ min: 5, max: 255 }).withMessage('Enter your home address.'),
    body('emergencyName').isString().trim().isLength({ min: 2, max: 150 }).withMessage('Enter an emergency contact name.'),
    body('emergencyRelationship').isString().trim().isLength({ min: 2, max: 50 }).withMessage('Enter the relationship, e.g. Mother.'),
    body('emergencyNumber').isString().trim().matches(PHONE).withMessage('Enter a valid contact number.'),
  ],
  2: [
    body('departmentId').isInt({ min: 1 }).withMessage('Choose a department.').toInt(),
    body('programId').isInt({ min: 1 }).withMessage('Choose a program.').toInt(),
  ],
  3: [
    body('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose your year level.').toInt(),
    body('studentType').isIn(['new', 'continuing', 'transferee']).withMessage('Choose your student type.'),
  ],
};

router.get('/', applicationController.show);

// One route per step, each with its own rules.
for (const step of [1, 2, 3]) {
  router.put(`/steps/${step}`, validate(STEP_RULES[step]), applicationController.saveStep(step));
}

router.post(
  '/documents/:requirementId',
  validate([param('requirementId').isInt({ min: 1 }).withMessage('Invalid requirement.')]),
  // The body is the raw file (any content type), up to 25 MB; the
  // service then applies the real limit from Settings.
  express.raw({ type: () => true, limit: '25mb' }),
  applicationController.upload
);

router.get(
  '/documents/:documentId/file',
  validate([param('documentId').isInt({ min: 1 }).withMessage('Invalid file.')]),
  applicationController.file
);

router.post(
  '/submit',
  validate([body('confirmed').isBoolean({ strict: true }).withMessage('Tick the box to confirm.')]),
  applicationController.submit
);

module.exports = router;