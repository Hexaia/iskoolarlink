// backend/routes/admin/students.js
// Administrator-only Student Management routes, mounted at /api/admin/students.

const express = require('express');
const { body, param, query } = require('express-validator');

const studentController = require('../../controllers/studentController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { STATUSES } = require('../../services/studentService');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));
const { mobileRule, phoneRule } = require('../../middleware/fieldRules');
const { squashSpaces, normalizeStudentNumber } = require('../../utils/normalize');
const NAME = /^[\p{L} .'-]+$/u;           // letters, spaces, dots, apostrophes, dashess // e.g. +63 917 555 0142 or 0917-555-0142

const yearsAgo = (years) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return d.toISOString().slice(0, 10);
};

const name = (field, label, required = true) => {
  const start = required ? body(field) : body(field).optional({ values: 'falsy' });
  const chain = start.isString().withMessage(`${label} is required.`).trim().customSanitizer(squashSpaces);  return (required ? chain.notEmpty().withMessage(`${label} is required.`) : chain)
    .isLength({ max: 80 }).withMessage(`${label} is too long.`)
    .matches(NAME).withMessage(`${label} can only contain letters, spaces, dots, apostrophes and dashes.`);
};

// Personal details: the same rules as step 1 of the student's own form.
const personalRules = [
  name('firstName', 'First name'),
  name('middleName', 'Middle name', false),
  name('lastName', 'Last name'),
  body('birthDate').isISO8601({ strict: true }).withMessage('Enter the date of birth.')
    .custom((v) => v <= yearsAgo(10) && v >= yearsAgo(100)).withMessage('Check the date of birth.'),
  body('gender').optional({ values: 'falsy' })
    .isIn(['Female', 'Male', 'Prefer not to say']).withMessage('Choose an option.'),
  mobileRule('contactNumber'),
  body('homeAddress').isString().trim().isLength({ min: 5, max: 255 }).withMessage('Enter the home address.'),
  body('emergencyName').isString().trim().isLength({ min: 2, max: 150 }).withMessage('Enter an emergency contact name.'),
  body('emergencyRelationship').isString().trim().isLength({ min: 2, max: 50 }).withMessage('Enter the relationship, e.g. Mother.'),
  phoneRule('emergencyNumber'),
];

// Academic details: required when adding, optional when editing
// (invited applicants may not have chosen a program yet).
const academicRules = (required) => {
  const field = (f) => (required ? body(f) : body(f).optional({ values: 'null' }));
  return [
    field('departmentId').isInt({ min: 1 }).withMessage('Choose a department.').toInt(),
    field('programId').isInt({ min: 1 }).withMessage('Choose a program.').toInt(),
    field('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose a year level.').toInt(),
  ];
};

const studentIdRule = param('studentId').isInt({ min: 1 }).withMessage('Invalid student.');
const reasonRule = body('reason').isString().withMessage('Please give a short reason.').trim()
  .isLength({ min: 5 }).withMessage('Please give a short reason (at least 5 characters).')
  .isLength({ max: 300 }).withMessage('Keep the reason under 300 characters.');

router.get('/options', studentController.options);

router.get(
  '/',
  validate([
    query('search').optional().isString().withMessage('Invalid search.').isLength({ max: 100 }).withMessage('Search is too long.'),
    query('departmentId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid department.'),
    query('programId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid program.'),
    query('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Invalid term.'),
    query('status').optional({ values: 'falsy' }).isString().isIn(STATUSES).withMessage('Unknown status.'),
    query('archived').optional({ values: 'falsy' }).isIn(['0', '1']).withMessage('Invalid filter.'),
    query('page').optional().isInt({ min: 1, max: 100000 }).withMessage('Invalid page.'),
  ]),
  studentController.list
);

router.post(
  '/',
  validate([
    ...personalRules,
    body('email').isString().withMessage('Enter a valid email address.').trim()
      .isEmail().withMessage('Enter a valid email address.')
      .isLength({ max: 191 }).withMessage('That email is too long.'),
        body('studentNumber').optional({ values: 'falsy' }).isString().customSanitizer(normalizeStudentNumber)
      .matches(/^\d{4}-\d{5}$/).withMessage('Use the format 2026-00142, or leave it blank.'),
    ...academicRules(true),
  ]),
  studentController.create
);

router.get('/:studentId', validate([studentIdRule]), studentController.detail);
router.patch('/:studentId', validate([studentIdRule, ...personalRules, ...academicRules(false)]), studentController.update);
router.post('/:studentId/archive', validate([studentIdRule, reasonRule]), studentController.archive);
router.post('/:studentId/restore', validate([studentIdRule, reasonRule]), studentController.restore);
// Regular / irregular (revision 7B): irregular students choose their own classes.
router.patch(
  '/:studentId/irregular',
  validate([studentIdRule, body('irregular').isBoolean({ strict: true }).withMessage('Choose regular or irregular.')]),
  studentController.setIrregular
);

module.exports = router;