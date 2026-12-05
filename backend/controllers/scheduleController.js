// backend/controllers/scheduleController.js
// Web layer for the section Schedule panel. Administrator only.

const scheduleService = require('../services/scheduleService');

/** GET /api/admin/schedule/sections/:sectionId */
async function show(req, res) {
  res.json({ ok: true, ...(await scheduleService.getSchedule(Number(req.params.sectionId))) });
}

/** POST /api/admin/schedule/sections/:sectionId/classes  { subjectId } */
async function addClass(req, res) {
  const result = await scheduleService.addClass(Number(req.params.sectionId), Number(req.body.subjectId), req.user.id, req);
  res.status(201).json({ ok: true, ...result });
}

/** DELETE /api/admin/schedule/classes/:classId */
async function removeClass(req, res) {
  res.json({ ok: true, ...(await scheduleService.removeClass(Number(req.params.classId), req.user.id, req)) });
}

/** POST /api/admin/schedule/classes/:classId/meetings  { day, start, end, roomId } */
async function addMeeting(req, res) {
  const result = await scheduleService.addMeeting(
    Number(req.params.classId),
    { day: req.body.day, start: req.body.start, end: req.body.end, roomId: Number(req.body.roomId) },
    req.user.id,
    req
  );
  res.status(201).json({ ok: true, ...result });
}

/** POST /api/admin/schedule/classes/:classId/meeting-days  { days: [1,3], start, end, roomId, meetingType } */
async function addMeetings(req, res) {
  const result = await scheduleService.addMeetings(
    Number(req.params.classId),
    {
      days: req.body.days,
      start: req.body.start,
      end: req.body.end,
      roomId: Number(req.body.roomId),
      meetingType: req.body.meetingType,
    },
    req.user.id,
    req
  );
  res.status(201).json({ ok: true, ...result });
}

/** DELETE /api/admin/schedule/meetings/:meetingId */
async function removeMeeting(req, res) {
  res.json({ ok: true, ...(await scheduleService.removeMeeting(Number(req.params.meetingId), req.user.id, req)) });
}

/** GET /api/admin/schedule/rooms/:roomId?termId= */
async function room(req, res) {
  res.json({ ok: true, ...(await scheduleService.roomAvailability(Number(req.params.roomId), Number(req.query.termId))) });
}

module.exports = { show, addClass, removeClass, addMeeting, addMeetings, removeMeeting, room };
