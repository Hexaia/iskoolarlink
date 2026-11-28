// backend/controllers/catalogController.js
// Web layer for subjects, rooms and room unavailability. Administrator only.

const catalogService = require('../services/catalogService');

const queryInt = (value) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);
const queryText = (value) => (typeof value === 'string' ? value.trim() : '');

/** GET /api/admin/catalog/subjects?search=&departmentId=&programId=&yearLevel=&semester=&page= */
async function listSubjects(req, res) {
  const q = req.query;
  const programId = q.programId === 'ge' ? 'ge' : queryInt(q.programId);
  const semester = catalogService.SEMESTERS.includes(q.semester) ? q.semester : undefined;
  res.json({
    ok: true,
    ...(await catalogService.listSubjects({
      search: queryText(q.search).slice(0, 100),
      departmentId: queryInt(q.departmentId),
      programId,
      yearLevel: queryInt(q.yearLevel),
      semester,
      page: queryInt(q.page) || 1,
    })),
  });
}

async function createSubject(req, res) {
  res.status(201).json({ ok: true, ...(await catalogService.createSubject(req.body, req.user.id, req)) });
}

async function updateSubject(req, res) {
  res.json({ ok: true, ...(await catalogService.updateSubject(Number(req.params.subjectId), req.body, req.user.id, req)) });
}

/** GET /api/admin/catalog/rooms */
async function listRooms(req, res) {
  res.json({ ok: true, rooms: await catalogService.listRooms() });
}

async function createRoom(req, res) {
  res.status(201).json({ ok: true, ...(await catalogService.createRoom(req.body, req.user.id, req)) });
}

async function updateRoom(req, res) {
  res.json({ ok: true, ...(await catalogService.updateRoom(Number(req.params.roomId), req.body, req.user.id, req)) });
}

async function addRoomBlock(req, res) {
  res.status(201).json({ ok: true, ...(await catalogService.addRoomBlock(Number(req.params.roomId), req.body, req.user.id, req)) });
}

async function removeRoomBlock(req, res) {
  res.json({
    ok: true,
    ...(await catalogService.removeRoomBlock(Number(req.params.roomId), Number(req.params.blockId), req.user.id, req)),
  });
}

module.exports = { listSubjects, createSubject, updateSubject, listRooms, createRoom, updateRoom, addRoomBlock, removeRoomBlock };