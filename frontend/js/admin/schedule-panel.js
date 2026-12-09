// frontend/js/admin/schedule-panel.js
// The section Schedule panel (Phase 2 decision Q7), opened from the
// section panel on the Classes and sections page:
//   - add a subject (class) to the section, or all fitting subjects at
//     once ("Load curriculum subjects")
//   - add meeting times to each class: one or more days at once
//     ("Mon + Wed 8:00–9:30"), a room, and Lecture or Laboratory (filled
//     in from the room's type)
//   - each class shows its weekly hours: scheduled vs expected from its
//     lecture and laboratory units (information only)
//   - see when a room is already busy before choosing it
//   - remove meeting times and subjects
// The server refuses overlaps (same room, same section, unavailable room);
// its message is shown right under the form that caused it.
//
//   import { openSchedule } from '/js/admin/schedule-panel.js';
//   openSchedule(sectionId, { onChange })

import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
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
  const input = field ? form.elements.namedItem(field) : null;
  if (input && input.setAttribute) input.setAttribute('aria-invalid', 'true');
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
  if (availableSubjects.length > 1 && canEdit) {
    const all = el('button', 'btn btn-secondary btn-block schedule-load',
      `Load curriculum subjects (add all ${availableSubjects.length})`);
    all.type = 'button';
    all.addEventListener('click', () => loadCurriculum(all, addForm));
    addForm.append(all);
  }
  body.append(addForm);

  // ---- classes ----
  if (!classes.length) body.append(el('p', 'dash-empty', 'No subjects scheduled yet.'));
  for (const cls of classes) body.append(classCard(cls, rooms, canEdit));
}

function classCard(cls, rooms, canEdit) {
  const card = el('section', 'schedule-class');
  const head = el('div', 'schedule-class-head');
  const name = el('h3', 'schedule-class-title', `${cls.code} · ${cls.title}`);
  head.append(name, el('span', 'schedule-units', cls.labUnits
    ? `${formatUnits(cls.units)} units (${formatUnits(cls.lecUnits)} lec + ${formatUnits(cls.labUnits)} lab)`
    : `${formatUnits(cls.units)} units`));
  if (canEdit) {
    const remove = el('button', 'btn-link schedule-remove', 'Remove subject');
    remove.type = 'button';
    remove.addEventListener('click', () => removeSubject(cls));
    head.append(remove);
  }
    card.append(head, hoursLine(cls), instructorRow(cls, canEdit));

  // existing meeting times
  const list = el('ul', 'schedule-meetings');
  if (!cls.meetings.length) list.append(el('li', 'schedule-none', 'No meeting times yet.'));
  for (const m of cls.meetings) {
    const li = el('li');
    const text = el('span', '', `${DAYS[m.day]} ${clock(m.start)}–${clock(m.end)} · ${m.roomCode} `);
    text.append(el('span', `schedule-type is-${m.type}`, m.type === 'laboratory' ? 'Lab' : 'Lec'));
    li.append(text);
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

  // add meeting times: day buttons, start, end, room, type
  const form = el('form', 'schedule-meeting-form');
  form.noValidate = true;
  const days = el('div', 'schedule-days');
  days.setAttribute('role', 'group');
  days.setAttribute('aria-label', `Days for ${cls.code}`);
  for (let d = 1; d <= 6; d += 1) {
    const label = el('label', 'schedule-day');
    const box = el('input');
    Object.assign(box, { type: 'checkbox', name: 'days', value: d });
    box.setAttribute('aria-label', DAY_LONG[d]);
    label.append(box, el('span', '', DAYS[d]));
    days.append(label);
  }
  const start = el('input', 'input');
  Object.assign(start, { type: 'time', name: 'start', min: '06:00', max: '22:00', step: 900, value: '08:00' });
  start.setAttribute('aria-label', `Start time for ${cls.code}`);
  const end = el('input', 'input');
  Object.assign(end, { type: 'time', name: 'end', min: '06:00', max: '22:00', step: 900, value: '09:30' });
  end.setAttribute('aria-label', `End time for ${cls.code}`);
  const room = el('select', 'input');
  room.name = 'roomId';
  room.setAttribute('aria-label', `Room for ${cls.code}`);
  room.append(option('', rooms.length ? 'Room' : 'No rooms yet'));
  rooms.forEach((r) => room.append(option(r.id, `${r.code}${r.roomType === 'laboratory' ? ' · lab' : ''}${r.capacity ? ` · ${r.capacity}` : ''}`)));
  const type = el('select', 'input');
  type.name = 'meetingType';
  type.setAttribute('aria-label', `Lecture or laboratory for ${cls.code}`);
  type.append(option('lecture', 'Lecture'), option('laboratory', 'Laboratory'));
  // A subject with only lab units starts as Laboratory.
  if (!cls.lecUnits && cls.labUnits) type.value = 'laboratory';
  const add = el('button', 'btn btn-secondary', 'Add time');
  add.type = 'submit';
  const fields = el('div', 'schedule-meeting-row');
  fields.append(start, end, room, type, add);
  const busy = el('p', 'field-hint schedule-busy');
  form.append(days, fields, el('p', 'field-error'), busy);

  room.addEventListener('change', () => {
    const chosen = rooms.find((r) => String(r.id) === room.value);
    if (chosen) type.value = chosen.roomType === 'laboratory' ? 'laboratory' : 'lecture';
    showRoomBusy(room.value, busy);
  });
  form.addEventListener('submit', (event) => addMeeting(event, cls, form, add));
  card.append(form);
  return card;
}

/** "Instructor (optional)" with a Save button, or just the name when closed. */
function instructorRow(cls, canEdit) {
  if (!canEdit) {
    return el('p', 'schedule-instructor-text', cls.instructorName ? `Instructor: ${cls.instructorName}` : '');
  }
  const form = el('form', 'schedule-instructor');
  form.noValidate = true;
  const input = el('input', 'input');
  Object.assign(input, { type: 'text', name: 'instructorName', maxLength: 120, value: cls.instructorName, placeholder: 'Instructor (optional)', autocomplete: 'off' });
  input.setAttribute('aria-label', `Instructor for ${cls.code} (optional)`);
    input.dataset.confirmLabel = `Instructor for ${cls.code}`;
  const save = el('button', 'btn btn-secondary', 'Save');
  save.type = 'submit';
  save.disabled = true;
  const note = el('span', 'schedule-instructor-note');
  note.setAttribute('aria-live', 'polite');
  input.addEventListener('input', () => {
    save.disabled = input.value.trim() === cls.instructorName;
    note.textContent = '';
  });
  form.append(input, save, note, el('p', 'field-error'));
    let before = snapshotForm(form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
        // Ask only when an instructor name is being replaced or cleared.
    if (cls.instructorName && !(await confirmChanges(form, before, { subject: `${cls.code} · ${cls.title || 'class'}` }))) return;
    setBusy(save, true, 'Saving...');
    try {
      const result = await api.put(`/api/admin/section-tools/classes/${cls.id}/instructor`, { instructorName: input.value.trim() || null });
      cls.instructorName = result.instructorName || '';
      input.value = cls.instructorName;
      before = snapshotForm(form);
      note.textContent = cls.instructorName ? 'Saved.' : 'Cleared.';
      form.querySelector('.field-error').textContent = '';
    } catch (error) {
      showFormError(form, error);
    } finally {
      setBusy(save, false);
      save.disabled = input.value.trim() === cls.instructorName;
    }
  });
  return form;
}

/** "Scheduled 3 of 5 hours a week: lecture 1.5 of 2, laboratory 1.5 of 3" */
function hoursLine(cls) {
  const { lecture, laboratory } = cls.hours;
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const expected = lecture.expected + laboratory.expected;
  const scheduled = lecture.scheduled + laboratory.scheduled;
  const parts = [];
  if (lecture.expected || lecture.scheduled) parts.push(`lecture ${fmt(lecture.scheduled)} of ${fmt(lecture.expected)}`);
  if (laboratory.expected || laboratory.scheduled) parts.push(`laboratory ${fmt(laboratory.scheduled)} of ${fmt(laboratory.expected)}`);
  const done = lecture.scheduled >= lecture.expected && laboratory.scheduled >= laboratory.expected;
  return el('p', `schedule-hours${done ? ' is-done' : ''}`,
    `Scheduled ${fmt(scheduled)} of ${fmt(expected)} hours a week${parts.length ? `: ${parts.join(', ')}` : ''}.`);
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

/** Adds every subject that fits the section and isn't in it yet. */
async function loadCurriculum(button, form) {
  setBusy(button, true, 'Adding...');
  try {
    const result = await api.post(`/api/admin/section-tools/sections/${current.sectionId}/load-curriculum`, {});
    await reload();
    await showDialog({
      title: `${result.added.length} subject${result.added.length === 1 ? '' : 's'} added.`,
      message: `${result.added.join(', ')}.${result.students ? ` The ${result.students} student${result.students === 1 ? '' : 's'} already in this section ${result.students === 1 ? 'is' : 'are'} now registered in ${result.added.length === 1 ? 'it' : 'them'}.` : ''} Add their meeting times below.`,
      confirmText: 'Done',
    });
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
  const days = [...form.querySelectorAll('input[name="days"]:checked')].map((b) => Number(b.value));
  const payload = { days, start: f.start.value, end: f.end.value, roomId: Number(f.roomId.value), meetingType: f.meetingType.value };
  if (!days.length) {
    showFormError(form, { message: 'Choose at least one day.' });
    return;
  }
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
    const result = await api.post(`/api/admin/schedule/classes/${cls.id}/meeting-days`, payload);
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