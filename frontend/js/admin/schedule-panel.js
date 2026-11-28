// frontend/js/admin/schedule-panel.js
// The section Schedule panel (Phase 2 decision Q7), opened from the
// section panel on the Classes and sections page:
//   - add a subject (class) to the section
//   - add meeting times (day, start, end, room) to each class
//   - see when a room is already busy before choosing it
//   - remove meeting times and subjects
// The server refuses overlaps (same room, same section, unavailable room);
// its message is shown right under the form that caused it.
//
//   import { openSchedule } from '/js/admin/schedule-panel.js';
//   openSchedule(sectionId, { onChange })

import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';

const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_LONG = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

let dialog = null;
let current = null;  // { sectionId, onChange, data }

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
/** "13:30" -> "1:30 PM" */
function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const formatUnits = (u) => (Number.isInteger(u) ? String(u) : u.toFixed(1));

/** Builds the empty dialog once and reuses it. */
function ensureDialog() {
  if (dialog) return dialog;
  dialog = el('dialog', 'dialog dialog-schedule');
  dialog.setAttribute('aria-labelledby', 'schedule-title');

  const header = el('div', 'dialog-header');
  const title = el('h2', 'dialog-title', 'Schedule');
  title.id = 'schedule-title';
  const close = el('button', 'dialog-close', '×');
  close.type = 'button';
  close.dataset.dialogClose = '';
  close.setAttribute('aria-label', 'Close');
  header.append(title, close);

  const body = el('div', 'dialog-body');
  body.id = 'schedule-body';
  const actions = el('div', 'dialog-actions is-stacked');
  const done = el('button', 'btn btn-secondary', 'Close');
  done.type = 'button';
  done.dataset.dialogClose = '';
  actions.append(done);

  dialog.append(header, body, actions);
  document.body.append(dialog);
  return dialog;
}

/** Shows a server message under one form and marks the field it is about. */
function showFormError(form, error) {
  form.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
  const slot = form.querySelector('.field-error');
  const field = error.details ? Object.keys(error.details)[0] : null;
  if (field && form.elements.namedItem(field)) form.elements.namedItem(field).setAttribute('aria-invalid', 'true');
  slot.textContent = (field && error.details[field]) || error.message;
}

// ---------------- rendering ----------------
function render() {
  const { section, classes, totalUnits, availableSubjects, rooms } = current.data;
  document.getElementById('schedule-title').textContent = `${section.name} schedule`;
  const body = document.getElementById('schedule-body');
  body.replaceChildren();

  body.append(el('p', 'dialog-text',
    `${section.termLabel} · ${classes.length} subject${classes.length === 1 ? '' : 's'} · ${formatUnits(totalUnits)} units`
    + `${section.isActive ? '' : ' · Section closed: reopen it to change the schedule'}`));

  // ---- add a subject ----
  const addForm = el('form', 'schedule-add');
  addForm.noValidate = true;
  const label = el('label', 'label', 'Add a subject');
  label.htmlFor = 'schedule-subject';
  const select = el('select', 'input');
  select.id = 'schedule-subject';
  select.name = 'subjectId';
  if (availableSubjects.length) {
    availableSubjects.forEach((s) => select.append(option(s.id,
      `${s.code} · ${s.title} (${formatUnits(s.units)} units${s.isGe ? ', GE' : ''})`)));
  } else {
    select.append(option('', 'No more subjects match this section'));
  }
  const addButton = el('button', 'btn btn-primary', 'Add subject');
  addButton.type = 'submit';
  const canEdit = section.isActive;
  select.disabled = !availableSubjects.length || !canEdit;
  addButton.disabled = !availableSubjects.length || !canEdit;
  const row = el('div', 'schedule-add-row');
  row.append(select, addButton);
  addForm.append(label, row, el('p', 'field-error'));
  if (!availableSubjects.length) {
    addForm.append(el('p', 'field-hint',
      'Subjects appear here when they match this section’s program (or are GE of its department), year level and semester. Add them in the Subjects tab.'));
  }
  addForm.addEventListener('submit', (event) => addSubject(event, addForm, addButton));
  body.append(addForm);

  // ---- classes ----
  if (!classes.length) body.append(el('p', 'dash-empty', 'No subjects scheduled yet.'));
  for (const cls of classes) body.append(classCard(cls, rooms, canEdit));
}

function classCard(cls, rooms, canEdit) {
  const card = el('section', 'schedule-class');
  const head = el('div', 'schedule-class-head');
  const name = el('h3', 'schedule-class-title', `${cls.code} · ${cls.title}`);
  head.append(name, el('span', 'schedule-units', `${formatUnits(cls.units)} units`));
  if (canEdit) {
    const remove = el('button', 'btn-link schedule-remove', 'Remove subject');
    remove.type = 'button';
    remove.addEventListener('click', () => removeSubject(cls));
    head.append(remove);
  }
  card.append(head);

  // existing meeting times
  const list = el('ul', 'schedule-meetings');
  if (!cls.meetings.length) list.append(el('li', 'schedule-none', 'No meeting times yet.'));
  for (const m of cls.meetings) {
    const li = el('li');
    li.append(el('span', '', `${DAYS[m.day]} ${clock(m.start)}–${clock(m.end)} · ${m.roomCode}`));
    if (canEdit) {
      const x = el('button', 'btn-link schedule-remove', 'Remove');
      x.type = 'button';
      x.setAttribute('aria-label', `Remove ${DAY_LONG[m.day]} ${clock(m.start)} meeting`);
      x.addEventListener('click', () => removeMeeting(m));
      li.append(x);
    }
    list.append(li);
  }
  card.append(list);
  if (!canEdit) return card;

  // add a meeting time
  const form = el('form', 'schedule-meeting-form');
  form.noValidate = true;
  const day = el('select', 'input');
  day.name = 'day';
  day.setAttribute('aria-label', `Day for ${cls.code}`);
  for (let d = 1; d <= 6; d += 1) day.append(option(d, DAY_LONG[d]));
  const start = el('input', 'input');
  Object.assign(start, { type: 'time', name: 'start', min: '06:00', max: '22:00', step: 900, value: '08:00' });
  start.setAttribute('aria-label', `Start time for ${cls.code}`);
  const end = el('input', 'input');
  Object.assign(end, { type: 'time', name: 'end', min: '06:00', max: '22:00', step: 900, value: '10:00' });
  end.setAttribute('aria-label', `End time for ${cls.code}`);
  const room = el('select', 'input');
  room.name = 'roomId';
  room.setAttribute('aria-label', `Room for ${cls.code}`);
  room.append(option('', rooms.length ? 'Choose a room' : 'No rooms yet'));
  rooms.forEach((r) => room.append(option(r.id, `${r.code}${r.capacity ? ` (${r.capacity} seats)` : ''}`)));
  const add = el('button', 'btn btn-secondary', 'Add time');
  add.type = 'submit';
  const fields = el('div', 'schedule-meeting-row');
  fields.append(day, start, end, room, add);
  const busy = el('p', 'field-hint schedule-busy');
  form.append(fields, el('p', 'field-error'), busy);

  room.addEventListener('change', () => showRoomBusy(room.value, busy));
  form.addEventListener('submit', (event) => addMeeting(event, cls, form, add));
  card.append(form);
  return card;
}

/** "DIT 201 is busy: Mon 8:00 AM–10:00 AM (ITEC 101 · BSIT 1-A); ..." */
async function showRoomBusy(roomId, target) {
  target.textContent = '';
  if (!roomId) return;
  try {
    const { room, busy } = await api.get(`/api/admin/schedule/rooms/${roomId}?termId=${current.data.section.termId}`);
    target.textContent = busy.length
      ? `${room.code} is busy: ${busy.map((b) => `${DAYS[b.day]} ${clock(b.start)}–${clock(b.end)} (${b.label})`).join('; ')}.`
      : `${room.code} is free all week this term.`;
  } catch {
    target.textContent = '';
  }
}

// ---------------- actions ----------------
async function reload() {
  current.data = await api.get(`/api/admin/schedule/sections/${current.sectionId}`);
  render();
  if (current.onChange) current.onChange();
}

async function addSubject(event, form, button) {
  event.preventDefault();
  const subjectId = Number(form.elements.subjectId.value);
  if (!subjectId) return;
  setBusy(button, true, 'Adding...');
  try {
    const result = await api.post(`/api/admin/schedule/sections/${current.sectionId}/classes`, { subjectId });
    await reload();
    if (result.studentsRegistered > 0) {
      await showDialog({
        title: 'Subject added.',
        message: `${result.studentsRegistered} student${result.studentsRegistered === 1 ? ' was' : 's were'} already in this section and ${result.studentsRegistered === 1 ? 'is' : 'are'} now registered in it.`,
        confirmText: 'Done',
      });
    }
  } catch (error) {
    setBusy(button, false);
    showFormError(form, error);
  }
}

async function removeSubject(cls) {
  const yes = await showDialog({
    title: `Remove ${cls.code}?`,
    message: 'Its meeting times are removed too, and students in this section are no longer registered in it. This is refused once grades exist.',
    confirmText: 'Remove subject',
    cancelText: 'Cancel',
    danger: true,
  });
  if (!yes) return;
  try {
    await api.delete(`/api/admin/schedule/classes/${cls.id}`);
    await reload();
  } catch (error) {
    await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  }
}

async function addMeeting(event, cls, form, button) {
  event.preventDefault();
  const f = form.elements;
  const payload = { day: Number(f.day.value), start: f.start.value, end: f.end.value, roomId: Number(f.roomId.value) };
  if (!payload.roomId) {
    showFormError(form, { message: 'Choose a room.', details: { roomId: 'Choose a room.' } });
    return;
  }
  if (!payload.start || !payload.end || payload.end <= payload.start) {
    showFormError(form, { message: 'End time must be after the start time.', details: { end: 'End time must be after the start time.' } });
    return;
  }
  setBusy(button, true, 'Adding...');
  try {
    const result = await api.post(`/api/admin/schedule/classes/${cls.id}/meetings`, payload);
    await reload();
    if (result.warning) await showDialog({ title: 'Added, with a note.', message: result.warning, confirmText: 'OK' });
  } catch (error) {
    setBusy(button, false);
    showFormError(form, error);
  }
}

async function removeMeeting(meeting) {
  try {
    await api.delete(`/api/admin/schedule/meetings/${meeting.id}`);
    await reload();
  } catch (error) {
    await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  }
}

/** Opens the panel for a section. onChange runs after every saved change. */
export async function openSchedule(sectionId, { onChange } = {}) {
  ensureDialog();
  current = { sectionId, onChange, data: null };
  document.getElementById('schedule-title').textContent = 'Loading…';
  document.getElementById('schedule-body').replaceChildren();
  if (!dialog.open) openStaticDialog(dialog);
  try {
    current.data = await api.get(`/api/admin/schedule/sections/${sectionId}`);
    render();
  } catch (error) {
    dialog.close();
    await showDialog({ title: 'The schedule could not load.', message: error.message, confirmText: 'Close' });
  }
}