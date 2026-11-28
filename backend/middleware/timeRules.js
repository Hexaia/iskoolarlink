// backend/middleware/timeRules.js
// Shared checks for a weekly time slot: { day, start, end }
//   day   1 = Monday ... 7 = Sunday
//   start "07:30", end "09:00" (24-hour clock, 15-minute steps,
//   between 06:00 and 22:00, end after start)

const { body } = require('express-validator');

const TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

function timeRules() {
  return [
    body('day').isInt({ min: 1, max: 7 }).withMessage('Choose a day.').toInt(),
    body('start').isString().matches(TIME).withMessage('Use a time like 07:30 (15-minute steps).')
      .custom((t) => toMinutes(t) >= 6 * 60).withMessage('Classes start at 06:00 at the earliest.'),
    body('end').isString().matches(TIME).withMessage('Use a time like 09:00 (15-minute steps).')
      .custom((t) => toMinutes(t) <= 22 * 60).withMessage('Classes end at 22:00 at the latest.')
      .custom((t, { req }) => typeof req.body.start !== 'string' || toMinutes(t) > toMinutes(req.body.start))
      .withMessage('End time must be after the start time.'),
  ];
}

module.exports = { timeRules, toMinutes };