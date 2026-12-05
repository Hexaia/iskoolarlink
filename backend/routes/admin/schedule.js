// backend/routes/admin/schedule.js
// Administrator-only routes for the section Schedule panel,
// mounted at /api/admin/schedule.

const express = require('express');
const { body, param, query } = require('express-validator');

const scheduleController = require('../../controllers/scheduleController');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { timeRules } = require('../../middleware/timeRules');

const router = express.Router();

// Every route below: signed in AND administrator.
router.use(requireAuth, requireRole('admin'));

const id = (name, label) => param(name).isInt({ min: 1 }).withMessage(`Invalid ${label}.`);

router.get('/sections/:sectionId', validate([id('sectionId', 'section')]), scheduleController.show);
router.post(
  '/sections/:sectionId/classes',
  validate([id('sectionId', 'section'), body('subjectId').isInt({ min: 1 }).withMessage('Choose a subject.')]),
  scheduleController.addClass
);
router.delete('/classes/:classId', validate([id('classId', 'class')]), scheduleController.removeClass);
router.post(
  '/classes/:classId/meetings',
  validate([id('classId', 'class'), ...timeRules(), body('roomId').isInt({ min: 1 }).withMessage('Choose a room.')]),
  scheduleController.addMeeting
);
// Several days at once ("MW 8:00–9:30"), with a lecture/laboratory type.
// timeRules() also checks one `day`, so its first rule is skipped here.
router.post(
  '/classes/:classId/meeting-days',
  validate([
    id('classId', 'class'),
    body('days').isArray({ min: 1, max: 7 }).withMessage('Choose at least one day.'),
    body('days.*').isInt({ min: 1, max: 7 }).withMessage('Choose a day.').toInt(),
    ...timeRules().slice(1),
    body('roomId').isInt({ min: 1 }).withMessage('Choose a room.'),
    body('meetingType').optional({ values: 'falsy' }).isIn(['lecture', 'laboratory']).withMessage('Choose Lecture or Laboratory.'),
  ]),
  scheduleController.addMeetings
);
router.delete('/meetings/:meetingId', validate([id('meetingId', 'meeting time')]), scheduleController.removeMeeting);
router.get(
  '/rooms/:roomId',
  validate([id('roomId', 'room'), query('termId').isInt({ min: 1 }).withMessage('Choose a term.')]),
  scheduleController.room
);

module.exports = router;