// backend/routes/studentApplication.js
// The signed-in student's enrollment application,
// mounted at /api/student/application.

const express = require('express');
const { body, param, query } = require('express-validator');

const applicationController = require('../controllers/applicationController');
const { requireAuth, requireRole } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();

// Every route below: signed in AND a student.
router.use(requireAuth, requireRole('student'));

const NAME = /^[\p{L} .'-]+$/u;  
const { mobileRule, phoneRule } = require('../middleware/fieldRules');
const { squashSpaces } = require('../utils/normalize');  // letters, spaces, dots, apostrophes, dashes
const name = (field, label, required = true) => {
  const start = required ? body(field) : body(field).optional({ values: 'falsy' });
  const chain = start.isString().withMessage(`${label} is required.`).trim().customSanitizer(squashSpaces);  return (required ? chain.notEmpty().withMessage(`${label} is required.`) : chain)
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
    mobileRule('contactNumber'),    
    body('email').isString().trim().isEmail().withMessage('Enter a valid email address.')
      .isLength({ max: 191 }).withMessage('That email is too long.'),
    body('homeAddress').isString().trim().isLength({ min: 5, max: 255 }).withMessage('Enter your home address.'),
    body('emergencyName').isString().trim().isLength({ min: 2, max: 150 }).withMessage('Enter an emergency contact name.'),
    body('emergencyRelationship').isString().trim().isLength({ min: 2, max: 50 }).withMessage('Enter the relationship, e.g. Mother.'),
    phoneRule('emergencyNumber'),
    ],
  2: [
    body('departmentId').isInt({ min: 1 }).withMessage('Choose a department.').toInt(),
    body('programId').isInt({ min: 1 }).withMessage('Choose a program.').toInt(),
  ],
  3: [
    body('yearLevel').isInt({ min: 1, max: 6 }).withMessage('Choose your year level.').toInt(),
    body('studentType').isIn(['new', 'continuing', 'transferee']).withMessage('Choose your student type.'),
  ],
};

router.get('/', applicationController.show);

// One route per step, each with its own rules.
for (const step of [1, 2, 3]) {
  router.put(`/steps/${step}`, validate(STEP_RULES[step]), applicationController.saveStep(step));
}
// Irregular students only (revision 7B): the classes offered this term,
// and saving the chosen classes. The service checks every rule.
router.get(
  '/classes/offerings',
  validate([
    query('programId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid program.'),
    query('yearLevel').optional({ values: 'falsy' }).isInt({ min: 1, max: 6 }).withMessage('Invalid year level.'),
    query('q').optional().isString().isLength({ max: 60 }).withMessage('Search for at most 60 characters.'),
  ]),
  applicationController.offerings
);
router.put(
  '/classes',
  validate([
    body('classIds').isArray({ min: 1, max: 20 }).withMessage('Choose 1 to 20 classes.'),
    body('classIds.*').isInt({ min: 1 }).withMessage('Invalid class.').toInt(),
  ]),
  applicationController.saveClasses
);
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