// frontend/js/admin/rooms.js
// Rooms tab of Class and Section Management:
//   - the list of rooms
//   - "+ Add room" / "Edit →" in one dialog
//   - in the same dialog: the times a room is unavailable (maintenance,
//     events), for one term or every term
// The class schedule (next step) will refuse those times and any room
// already in use.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const TYPE = { lecture: 'Lecture', laboratory: 'Laboratory', gymnasium: 'Gymnasium', field: 'Field', other: 'Other' };
const DAY_SHORT = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

let rooms = [];
let terms = [];
let editing = null; // the room open in the dialog (null = adding)
let before = null;  // what the form showed when it opened (for "Save these changes?")

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
function option(value, label) {
  const o = el('option', '', label);
  o.value = value;
  return o;
}

/** "07:00" -> "7:00 AM" */
function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function termName(termId) {
  if (!termId) return 'every term';
  const t = terms.find((x) => x.id === termId);
  return t ? t.label.replace('AY ', '') : 'one term';
}

// ---------------- table ----------------
function renderRooms() {
  const body = document.getElementById('rooms');
  body.replaceChildren();
  document.getElementById('rooms-empty').hidden = rooms.length > 0;
  for (const r of rooms) {
    const cls = r.isActive ? 'col-muted' : 'col-closed';
    const code = el('td', r.isActive ? 'col-name' : 'col-closed', r.code);
    if (!r.isActive) code.append(el('span', 'account-you', '(off)'));
    const edit = el('button', 'manage-link', 'Edit →');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Edit ${r.code}`);
    edit.addEventListener('click', () => openDialog(r));
    const action = el('td');
    action.append(edit);
    const tr = el('tr');
    tr.append(
      code,
      el('td', cls, r.name || '—'),
      el('td', cls, r.building || '—'),
      el('td', cls, TYPE[r.roomType]),
      el('td', cls, r.capacity ? String(r.capacity) : '—'),
      el('td', cls, r.blocks.length ? String(r.blocks.length) : 'None'),
      action
    );
    body.append(tr);
  }
}

async function loadRooms() {
  try {
    ({ rooms } = await api.get('/api/admin/catalog/rooms'));
    renderRooms();
    if (editing) {
      editing = rooms.find((r) => r.id === editing.id) || null;
      if (editing) renderBlocks();
    }
  } catch (error) {
    await showDialog({ title: 'Rooms could not load.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- add / edit room ----------------
const dialog = document.getElementById('room-dialog');
const form = document.getElementById('room-form');
const blockForm = document.getElementById('block-form');

function openDialog(room = null) {
  editing = room;
  form.reset();
  clearFieldErrors(form);
  clearFieldErrors(blockForm);
  const f = form.elements;
  document.getElementById('room-title').textContent = room ? `Edit ${room.code}` : 'Add room';
  document.getElementById('active-field').hidden = !room;
  document.getElementById('blocks-area').hidden = !room;
  if (room) {
    f.code.value = room.code;
    f.roomType.value = room.roomType;
    f.name.value = room.name || '';
    f.building.value = room.building || '';
    f.capacity.value = room.capacity || '';
    f.notes.value = room.notes || '';
    f.isActive.checked = room.isActive;
    renderBlocks();
  }
  if (!dialog.open) openStaticDialog(dialog);
  before = snapshotForm(form);
  f.code.focus();
}

async function saveRoom(event) {
  event.preventDefault();
  clearFieldErrors(form);
  const f = form.elements;
  const payload = {
    code: f.code.value.trim(),
    roomType: f.roomType.value,
    name: f.name.value.trim() || null,
    building: f.building.value.trim() || null,
    capacity: f.capacity.value ? Number(f.capacity.value) : null,
    notes: f.notes.value.trim() || null,
  };
  if (editing) payload.isActive = f.isActive.checked;
  if (payload.code.length < 2) {
    showFieldErrors(form, { code: 'Room code must be at least 2 characters.' }).focus();
    return;
  }

  if (editing && !(await confirmChanges(form, before, { subject: editing.name ? `${editing.code} · ${editing.name}` : editing.code }))) return;
  const button = document.getElementById('room-submit');
  setBusy(button, true, 'Saving...');
  try {
    if (editing) {
      await api.patch(`/api/admin/catalog/rooms/${editing.id}`, payload);
      await loadRooms();
      before = snapshotForm(form); // the dialog stays open, so the saved values are the new "before"
      await showDialog({ title: `${payload.code} saved.`, confirmText: 'Done' });
    } else {
      const { id } = await api.post('/api/admin/catalog/rooms', payload);
      await loadRooms();
      // Keep the dialog open on the new room so unavailable times can be added.
      openDialog(rooms.find((r) => r.id === id));
    }
  } catch (error) {
    const first = error.details ? showFieldErrors(form, error.details) : null;
    if (first) first.focus();
    else await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

// ---------------- unavailable times ----------------
function renderBlocks() {
  const list = document.getElementById('blocks');
  list.replaceChildren();
  if (!editing.blocks.length) list.append(el('li', '', 'This room is available at all times.'));
  for (const b of editing.blocks) {
    const li = el('li');
    const text = `${DAY_SHORT[b.day]} ${clock(b.start)}–${clock(b.end)} · ${termName(b.termId)}${b.reason ? ` · ${b.reason}` : ''}`;
    const remove = el('button', 'btn-link', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${text}`);
    remove.addEventListener('click', () => removeBlock(b));
    li.append(el('span', '', text), remove);
    list.append(li);
  }
}

async function addBlock(event) {
  event.preventDefault();
  clearFieldErrors(blockForm);
  const f = blockForm.elements;
  const payload = {
    day: Number(f.day.value),
    start: f.start.value,
    end: f.end.value,
    termId: f.termId.value ? Number(f.termId.value) : null,
    reason: f.reason.value.trim() || null,
  };
  if (!payload.start || !payload.end || payload.end <= payload.start) {
    showFieldErrors(blockForm, { end: 'End time must be after the start time.' }).focus();
    return;
  }
  const button = document.getElementById('block-submit');
  setBusy(button, true, 'Saving...');
  try {
    await api.post(`/api/admin/catalog/rooms/${editing.id}/blocks`, payload);
    f.reason.value = '';
    await loadRooms();
  } catch (error) {
    const first = error.details ? showFieldErrors(blockForm, error.details) : null;
    if (first) first.focus();
    else await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

async function removeBlock(block) {
  try {
    await api.delete(`/api/admin/catalog/rooms/${editing.id}/blocks/${block.id}`);
    await loadRooms();
  } catch (error) {
    await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'sections' });
  try {
    ({ terms } = await api.get('/api/admin/sections/options'));
  } catch {
    terms = [];
  }
  const termSelect = blockForm.elements.termId;
  termSelect.append(option('', 'Every term'));
  terms.forEach((t) => termSelect.append(option(t.id, `Only ${t.label.replace('AY ', '')}`)));

  document.getElementById('add-button').addEventListener('click', () => openDialog());
  form.addEventListener('submit', saveRoom);
  blockForm.addEventListener('submit', addBlock);
  dialog.addEventListener('close', () => { editing = null; });
  await loadRooms();
}

main();