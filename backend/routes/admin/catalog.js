// backend/routes/admin/catalog.js
// Administrator-only routes for subjects and rooms,
// mounted at /api/admin/catalog.

const express = require('express');
const { body, param } = require('express-validator');

const catalogController = require('../../controllers/catalogController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { timeRules } = require('../../middleware/timeRules');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

// ---------------- subjects ----------------
const subjectRules = [
  body('code').isString().withMessage('Subject code is required.').trim()
    .matches(/^[A-Za-z0-9 \-]{2,20}$/).withMessage('Use 2 to 20 letters, numbers, spaces or dashes, e.g. ITEC 101.'),
  body('title').isString().withMessage('Title is required.').trim()
    .isLength({ min: 3, max: 150 }).withMessage('Title must be 3 to 150 characters.'),
  body('description').optional({ values: 'null' }).isString().trim()
    .isLength({ max: 1000 }).withMessage('Keep the description under 1000 characters.'),
  // Lecture + laboratory units (the total is their sum). `units` alone is
  // still accepted from older screens: then it is all lecture.
  body('lecUnits').optional({ values: 'null' }).isFloat({ min: 0, max: 10 }).withMessage('Lecture units must be 0 to 10.')
    .custom((v) => Number.isInteger(Number(v) * 2)).withMessage('Use whole or half units, e.g. 2 or 1.5.'),
  body('labUnits').optional({ values: 'null' }).isFloat({ min: 0, max: 10 }).withMessage('Lab units must be 0 to 10.')
    .custom((v) => Number.isInteger(Number(v) * 2)).withMessage('Use whole or half units, e.g. 1 or 0.5.'),
  body('units').if(body('lecUnits').not().exists({ values: 'null' }))
    .isFloat({ min: 0.5, max: 10 }).withMessage('Units must be 0.5 to 10.')
    .custom((v) => Number.isInteger(Number(v) * 2)).withMessage('Use whole or half units, e.g. 3 or 1.5.'),
  body('departmentId').isInt({ min: 1 }).withMessage('Choose a department.'),
  body('programId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Choose a program.'),
  body('yearLevel').isInt({ min: 1, max: 4 }).withMessage('Choose a year level.'),
  body('semester').isIn(['first', 'second', 'midyear']).withMessage('Choose a semester.'),
];
const subjectIdRule = param('subjectId').isInt({ min: 1 }).withMessage('Invalid subject.');

router.get('/subjects', catalogController.listSubjects);
router.post('/subjects', validate(subjectRules), catalogController.createSubject);
router.patch(
  '/subjects/:subjectId',
  validate([subjectIdRule, ...subjectRules, body('isActive').isBoolean({ strict: true }).withMessage('Invalid status.')]),
  catalogController.updateSubject
);

// ---------------- rooms ----------------
const roomRules = [
  body('code').isString().withMessage('Room code is required.').trim()
    .isLength({ min: 2, max: 30 }).withMessage('Room code must be 2 to 30 characters.'),
  body('name').optional({ values: 'null' }).isString().trim().isLength({ max: 120 }).withMessage('Name is too long.'),
  body('building').optional({ values: 'null' }).isString().trim().isLength({ max: 120 }).withMessage('Building is too long.'),
  body('roomType').isIn(['lecture', 'laboratory', 'gymnasium', 'field', 'other']).withMessage('Choose a room type.'),
  body('capacity').optional({ values: 'falsy' }).isInt({ min: 1, max: 2000 }).withMessage('Capacity must be 1 to 2000.'),
  body('notes').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }).withMessage('Notes are too long.'),
];
const roomIdRule = param('roomId').isInt({ min: 1 }).withMessage('Invalid room.');

router.get('/rooms', catalogController.listRooms);
router.post('/rooms', validate(roomRules), catalogController.createRoom);
router.patch(
  '/rooms/:roomId',
  validate([roomIdRule, ...roomRules, body('isActive').isBoolean({ strict: true }).withMessage('Invalid status.')]),
  catalogController.updateRoom
);

router.post(
  '/rooms/:roomId/blocks',
  validate([
    roomIdRule,
    body('termId').optional({ values: 'falsy' }).isInt({ min: 1 }).withMessage('Choose a term.'),
    ...timeRules(),
    body('reason').optional({ values: 'null' }).isString().trim().isLength({ max: 255 }).withMessage('Reason is too long.'),
  ]),
  catalogController.addRoomBlock
);
router.delete(
  '/rooms/:roomId/blocks/:blockId',
  validate([roomIdRule, param('blockId').isInt({ min: 1 }).withMessage('Invalid time.')]),
  catalogController.removeRoomBlock
);

module.exports = router;