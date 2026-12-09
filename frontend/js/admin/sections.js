// frontend/js/admin/sections.js
// Classes and sections (A06):
//   - filters (term, department, program, year), four stat cards,
//     the section directory with pages
//   - "+ Create section" (SECTION dialog)
//   - "Create several": sections A, B, C... in one step, each with this
//     year's subjects, with a live preview of the names and subjects
//   - "Distribute students": spread the waiting students of one program
//     and year level over its open sections, with a preview first
//   - "Assign →" / "View →" opens the section panel (ASSIGN dialog):
//     seats, tick waiting students and assign them, students in the section
//   - "Edit section details": name, capacity, open/closed
// The server checks every rule again (capacity, matching program, ...).

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';
import { openSchedule } from '/js/admin/schedule-panel.js';

const YEAR = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const YEAR_WORD = ['', 'First year', 'Second year', 'Third year', 'Fourth year', 'Fifth year', 'Sixth year'];
const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);

const filters = { termId: '', departmentId: '', programId: '', yearLevel: '', page: 1 };
let terms = [];
let programs = [];
let openSection = null; // the section shown in the panel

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

/** "Bachelor of Science in Information Technology" -> "BS Information Technology" */
const shortProgram = (name) => name.replace(/^Bachelor of Science in /, 'BS ').replace(/^Bachelor of /, 'B ');

async function showError(error, form, rename = {}) {
  if (form && error.details && Object.keys(error.details).length) {
    const details = {};
    for (const [key, message] of Object.entries(error.details)) details[rename[key] || key] = message;
    const first = showFieldErrors(form, details);
    if (first) {
      first.focus();
      return;
    }
  }
  await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
}

// ---------------- filters ----------------
function fillProgramFilter() {
  const select = document.getElementById('filter-program');
  const keep = select.value;
  select.replaceChildren(option('', 'All programs'));
  programs
    .filter((p) => !filters.departmentId || String(p.departmentId) === filters.departmentId)
    .forEach((p) => select.append(option(p.id, `${p.code} · ${shortProgram(p.name)}`)));
  select.value = [...select.options].some((o) => o.value === keep) ? keep : '';
  filters.programId = select.value;
}

async function loadOptions() {
  const data = await api.get('/api/admin/sections/options');
  terms = data.terms;
  programs = data.programs;

  const termSelect = document.getElementById('filter-term');
  termSelect.replaceChildren(...terms.map((t) => option(t.id, t.label.replace('AY ', ''))));
  const current = terms.find((t) => t.isCurrent) || terms[0];
  if (current) {
    termSelect.value = current.id;
    filters.termId = String(current.id);
  }

  const deptSelect = document.getElementById('filter-department');
  const seen = new Map();
  programs.forEach((p) => seen.set(p.departmentId, p.departmentCode));
  for (const [id, code] of seen) deptSelect.append(option(id, code));
  fillProgramFilter();

  // Program and term choices for the three forms
  const programOptions = () => programs.map((p) => option(p.id, `${p.code} · ${shortProgram(p.name)}`));
  const termOptions = () => terms.map((t) => option(t.id, t.label));
  for (const prefix of ['create', 'batch', 'distribute']) {
    document.getElementById(`${prefix}-program`).replaceChildren(...programOptions());
    document.getElementById(`${prefix}-term`).replaceChildren(...termOptions());
  }
}

function setupFilters() {
  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('change', (event) => {
    filters[event.target.name] = event.target.value;
    if (event.target.name === 'departmentId') fillProgramFilter();
    filters.page = 1;
    loadSections();
  });
}

// ---------------- directory ----------------
function renderStats({ stats, term }) {
  document.getElementById('stat-sections').textContent = formatNumber(stats.activeSections);
  document.getElementById('stat-sections-note').textContent =
    `Across ${stats.programsCovered} program${stats.programsCovered === 1 ? '' : 's'}`;
  document.getElementById('stat-assigned').textContent = formatNumber(stats.assignedStudents);
  document.getElementById('stat-term-note').textContent = term ? term.label.split(' · ')[1] : '';
  document.getElementById('stat-seats').textContent = formatNumber(stats.availableSeats);
  document.getElementById('stat-full').textContent = formatNumber(stats.atCapacity);
}

function renderSections(data) {
  renderStats(data);
  const body = document.getElementById('sections');
  body.replaceChildren();
  document.getElementById('sections-empty').hidden = data.sections.length > 0;

  for (const s of data.sections) {
    const tr = el('tr');
    const muted = s.isActive ? 'col-muted' : 'col-closed';
    const name = el('td', s.isActive ? 'col-name' : 'col-closed', s.name);
    if (!s.isActive) name.append(el('span', 'account-you', '(closed)'));
    const full = s.assigned >= s.capacity;

    const action = el('td');
    const button = el('button', 'manage-link', s.isActive && !full ? 'Assign →' : 'View →');
    button.type = 'button';
    button.setAttribute('aria-label', `${s.isActive && !full ? 'Assign students to' : 'View'} ${s.name}`);
    button.addEventListener('click', () => openPanel(s.id));
    action.append(button);

    tr.append(
      name,
      el('td', muted, s.departmentCode),
      el('td', muted, shortProgram(s.programName)),
      el('td', muted, YEAR[s.yearLevel]),
      el('td', muted, String(s.capacity)),
      el('td', muted, `${s.assigned} / ${s.capacity}`),
      action
    );
    body.append(tr);
  }
  renderPager(data);
}

function renderPager({ total, page, pageCount, pageSize }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  document.getElementById('pager-count').textContent =
    total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${total} record${total === 1 ? '' : 's'}`;
  const nav = document.getElementById('pager-pages');
  nav.replaceChildren();
  if (pageCount <= 1) return;
  const add = (label, target, opts = {}) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.disabled = Boolean(opts.disabled);
    if (opts.current) b.setAttribute('aria-current', 'page');
    if (opts.aria) b.setAttribute('aria-label', opts.aria);
    b.addEventListener('click', () => { filters.page = target; loadSections(); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pageCount, aria: 'Next page' });
}

async function loadSections() {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  try {
    const data = await api.get(`/api/admin/sections?${params}`);
    filters.page = data.page;
    renderSections(data);
  } catch (error) {
    await showError(error);
  }
}

// ---------------- create ----------------
const createDialog = document.getElementById('create-dialog');
const createForm = document.getElementById('create-form');

function openCreate() {
  createForm.reset();
  clearFieldErrors(createForm);
  // Start from the filters, so "BSIT, 1st year" is already chosen if filtered.
  if (filters.programId) createForm.elements.programId.value = filters.programId;
  if (filters.yearLevel) createForm.elements.yearLevel.value = filters.yearLevel;
  createForm.elements.termId.value = filters.termId;
  openStaticDialog(createDialog);
  createForm.elements.name.focus();
}

async function submitCreate(event) {
  event.preventDefault();
  clearFieldErrors(createForm);
  const f = createForm.elements;
  const payload = {
    name: f.name.value.trim(),
    programId: Number(f.programId.value),
    yearLevel: Number(f.yearLevel.value),
    termId: Number(f.termId.value),
    capacity: Number(f.capacity.value),
  };
  const missing = {};
  if (payload.name.length < 2) missing.name = 'Section name is required, e.g. BSIT 1-A.';
  if (!Number.isInteger(payload.capacity) || payload.capacity < 1 || payload.capacity > 200) missing.capacity = 'Capacity must be 1 to 200.';
  if (Object.keys(missing).length) {
    showFieldErrors(createForm, missing).focus();
    return;
  }

  const button = document.getElementById('create-submit');
  setBusy(button, true, 'Creating...');
  try {
    await api.post('/api/admin/sections', payload);
    createDialog.close();
    await loadSections();
    await showDialog({ title: `${payload.name} created.`, message: 'You can now assign approved students to it.', confirmText: 'Done' });
  } catch (error) {
    await showError(error, createForm);
  } finally {
    setBusy(button, false);
  }
}

// ---------------- create several ----------------
const batchDialog = document.getElementById('batch-dialog');
const batchForm = document.getElementById('batch-form');
let prefixTouched = false; // stop filling the prefix once the admin types one
let planTimer = null;
let planned = null;        // the last preview from the server

/** Shows server messages under the batch form's fields (ids start with "batch-"). */
function showBatchErrors(details) {
  let first = null;
  for (const [name, message] of Object.entries(details)) {
    const slot = document.getElementById(`batch-${name}-error`);
    const input = batchForm.elements.namedItem(name);
    if (slot) slot.textContent = message;
    if (input && input.setAttribute) {
      input.setAttribute('aria-invalid', 'true');
      if (!first) first = input;
    }
  }
  return first;
}

function batchPayload() {
  const f = batchForm.elements;
  return {
    programId: Number(f.programId.value),
    yearLevel: Number(f.yearLevel.value),
    termId: Number(f.termId.value),
    count: Number(f.count.value),
    capacity: Number(f.capacity.value),
    prefix: f.prefix.value,
    addSubjects: f.addSubjects.checked,
  };
}

function suggestPrefix() {
  if (prefixTouched) return;
  const f = batchForm.elements;
  const program = programs.find((p) => String(p.id) === f.programId.value);
  f.prefix.value = program ? `${program.code} ${f.yearLevel.value}-` : '';
}

function renderPlan() {
  const box = document.getElementById('batch-preview');
  const submit = document.getElementById('batch-submit');
  box.replaceChildren();
  if (!planned) {
    submit.disabled = true;
    submit.textContent = 'Create sections';
    return;
  }
  const n = planned.names.length;
  const names = el('p');
  names.append('Will create: ', el('span', 'batch-names', planned.names.join(', ')));
  box.append(names);
  box.append(el('p', '', `${planned.term.label} · capacity ${planned.capacity} each.`));
  if (batchForm.elements.addSubjects.checked) {
    box.append(el('p', '', planned.subjects.length
      ? `Each gets ${planned.subjects.length} subject${planned.subjects.length === 1 ? '' : 's'} (${planned.units} units): ${planned.subjects.map((s) => s.code).join(', ')}.`
      : 'No switched-on subjects fit this program, year level and semester yet, so the sections start empty. Add subjects in the Subjects tab.'));
  }
  submit.disabled = false;
  submit.textContent = `Create ${n} section${n === 1 ? '' : 's'}`;
}

async function loadPlan() {
  clearFieldErrors(batchForm);
  planned = null;
  const payload = batchPayload();
  const box = document.getElementById('batch-preview');
  if (!payload.prefix.trim() || !(payload.count >= 1)) { renderPlan(); return; }
  try {
    planned = await api.post('/api/admin/section-tools/plan', payload);
    renderPlan();
  } catch (error) {
    renderPlan();
    if (error.details) showBatchErrors(error.details);
    box.replaceChildren(el('p', 'is-error', error.message));
  }
}

function schedulePlan() {
  clearTimeout(planTimer);
  planTimer = setTimeout(loadPlan, 300);
}

function openBatch() {
  batchForm.reset();
  clearFieldErrors(batchForm);
  prefixTouched = false;
  const f = batchForm.elements;
  if (filters.programId) f.programId.value = filters.programId;
  if (filters.yearLevel) f.yearLevel.value = filters.yearLevel;
  f.termId.value = filters.termId;
  suggestPrefix();
  planned = null;
  renderPlan();
  openStaticDialog(batchDialog);
  loadPlan();
}

async function submitBatch(event) {
  event.preventDefault();
  if (!planned) return;
  const button = document.getElementById('batch-submit');
  setBusy(button, true, 'Creating...');
  try {
    const result = await api.post('/api/admin/section-tools/batch', batchPayload());
    batchDialog.close();
    await loadSections();
    await showDialog({
      title: `${result.sections.length} section${result.sections.length === 1 ? '' : 's'} created.`,
      message: `${result.sections.map((s) => s.name).join(', ')}`
        + `${result.subjectCount ? `, each with ${result.subjectCount} subject${result.subjectCount === 1 ? '' : 's'}` : ''}.`
        + ' Add meeting times in “Manage schedule”, then assign students.',
      confirmText: 'Done',
    });
  } catch (error) {
    if (error.details) {
      const first = showBatchErrors(error.details);
      if (first) first.focus();
    } else {
      await showDialog({ title: 'No sections were created.', message: error.message, confirmText: 'Close' });
    }
    loadPlan();
  } finally {
    setBusy(button, false);
    if (!planned) renderPlan();
  }
}

// ---------------- section panel (assign) ----------------
const panel = document.getElementById('section-dialog');
const assignForm = document.getElementById('assign-form');

async function openPanel(sectionId) {
  if (!panel.open) openStaticDialog(panel);
  document.getElementById('section-facts').textContent = 'Loading…';
  document.getElementById('section-seats').textContent = '';
  document.getElementById('section-students').replaceChildren();
  clearFieldErrors(assignForm);

  let data;
  try {
    data = await api.get(`/api/admin/sections/${sectionId}/eligible`);
  } catch (error) {
    panel.close();
    await showError(error);
    return;
  }
  openSection = data.section;
  renderPanel(data);
}

function renderPanel({ section, students: waiting }) {
  const free = Math.max(0, section.capacity - section.assigned);
  document.getElementById('section-title').textContent = section.name;
  document.getElementById('section-facts').textContent =
    `${section.name} · ${section.departmentCode} · ${YEAR_WORD[section.yearLevel]} · ${section.termLabel}${section.isActive ? '' : ' · Closed'}`;
  const seats = document.getElementById('section-seats');
  seats.textContent = `${section.assigned} / ${section.capacity} students · ${free} seat${free === 1 ? '' : 's'} available`;
  seats.classList.toggle('is-full', free === 0);

  // Checklist: only when the section is open, has seats, and someone is waiting.
  let reason = '';
  if (!section.isActive) reason = 'This section is closed. Reopen it in “Edit section details” to assign students.';
  else if (free === 0) reason = 'This section is full. Raise its capacity or use another section.';
  else if (!waiting.length) reason = 'No approved students are waiting for this section. Students appear here after their enrollment application is approved for this program, year level and term.';
  const canAssign = !reason;

  const list = document.getElementById('assign-list');
  list.replaceChildren();
  for (const s of waiting) {
    const row = el('label', 'checkbox assign-item');
    const box = el('input');
    box.type = 'checkbox';
    box.value = s.enrollmentId;
    box.disabled = !canAssign;
    box.addEventListener('change', updateAssignCount);
    row.append(box, el('span', '', s.name), el('span', 'assign-number', s.studentNumber));
    list.append(row);
  }
  document.getElementById('assign-all-row').hidden = !canAssign || waiting.length < 2;
  document.getElementById('assign-all').checked = false;
  document.getElementById('assign-hint').textContent = reason;
  document.getElementById('assign-hint').hidden = !reason;
  updateAssignCount();

  const students = document.getElementById('section-students');
  students.replaceChildren();
  if (!section.students.length) students.append(el('li', '', 'No students assigned yet.'));
  for (const s of section.students) {
    const li = el('li');
    li.append(el('span', '', s.name), el('span', '', s.studentNumber));
    students.append(li);
  }
}

/** "Assign 3 students · 4 seats left"; stops ticking past the free seats. */
function updateAssignCount() {
  if (!openSection) return;
  const free = Math.max(0, openSection.capacity - openSection.assigned);
  const boxes = [...document.querySelectorAll('#assign-list input')];
  const ticked = boxes.filter((b) => b.checked).length;
  const usable = openSection.isActive && free > 0;
  boxes.forEach((b) => { b.disabled = !usable || (!b.checked && ticked >= free); });
  const submit = document.getElementById('assign-submit');
  submit.disabled = ticked === 0;
  submit.textContent = ticked
    ? `Assign ${ticked} student${ticked === 1 ? '' : 's'} · ${free - ticked} seat${free - ticked === 1 ? '' : 's'} left`
    : `Tick students to assign · ${free} seat${free === 1 ? '' : 's'} free`;
  const all = document.getElementById('assign-all');
  all.checked = ticked > 0 && ticked === Math.min(free, boxes.length);
}

function toggleAll(event) {
  const free = Math.max(0, openSection.capacity - openSection.assigned);
  const boxes = [...document.querySelectorAll('#assign-list input')];
  boxes.forEach((b, i) => { b.checked = event.target.checked && i < free; });
  updateAssignCount();
}

async function submitAssign(event) {
  event.preventDefault();
  clearFieldErrors(assignForm);
  const ids = [...document.querySelectorAll('#assign-list input:checked')].map((b) => Number(b.value));
  if (!ids.length) return;
  const button = document.getElementById('assign-submit');
  setBusy(button, true, 'Assigning...');
  try {
    const result = await api.post(`/api/admin/section-assign/sections/${openSection.id}`, { enrollmentIds: ids });
    await showDialog({
      title: `${result.assigned} student${result.assigned === 1 ? '' : 's'} assigned.`,
      message: `They are now enrolled in ${result.sectionName} and registered in its subjects. ${result.seatsLeft} seat${result.seatsLeft === 1 ? '' : 's'} left.`,
      confirmText: 'Done',
    });
    await Promise.all([openPanel(openSection.id), loadSections()]);
  } catch (error) {
    await showError(error, assignForm);
    await openPanel(openSection.id); // seats may have changed
  } finally {
    setBusy(button, false);
    updateAssignCount();
  }
}

// ---------------- distribute ----------------
const distributeDialog = document.getElementById('distribute-dialog');
const distributeForm = document.getElementById('distribute-form');
let distribution = null; // the last preview

function distributePayload() {
  const f = distributeForm.elements;
  return {
    programId: Number(f.programId.value),
    yearLevel: Number(f.yearLevel.value),
    termId: Number(f.termId.value),
    mode: f.mode.value,
  };
}

/** "Abad … Cruz" for a block of students. */
function nameRange(list) {
  if (!list.length) return '';
  if (list.length === 1) return list[0].lastName;
  return `${list[0].lastName} … ${list[list.length - 1].lastName}`;
}

function renderDistribution() {
  const box = document.getElementById('distribute-preview');
  const submit = document.getElementById('distribute-submit');
  box.replaceChildren();
  const d = distribution;
  if (!d) { submit.disabled = true; return; }
  const placed = d.sections.reduce((n, s) => n + s.gets.length, 0);

  box.append(el('p', 'distribute-summary', d.waiting
    ? `${d.waiting} student${d.waiting === 1 ? ' is' : 's are'} waiting · ${placed} can be placed.`
    : 'No approved students are waiting for these sections.'));
  if (!d.sections.length) {
    box.append(el('p', 'is-error', 'There are no open sections for this program, year level and term. Create them first.'));
  } else {
    const table = el('table', 'distribute-table');
    const head = el('tr');
    ['Section', 'Now', 'Adds', 'After', 'Students (A–Z)'].forEach((h) => { const th = el('th', '', h); th.scope = 'col'; head.append(th); });
    const thead = el('thead');
    thead.append(head);
    const body = el('tbody');
    for (const s of d.sections) {
      const tr = el('tr');
      tr.append(el('td', 'batch-names', s.name), el('td', '', `${s.assigned} / ${s.capacity}`),
        el('td', '', s.gets.length ? `+${s.gets.length}` : '—'),
        el('td', '', `${s.assigned + s.gets.length} / ${s.capacity}`), el('td', '', nameRange(s.gets) || '—'));
      body.append(tr);
    }
    table.append(thead, body);
    box.append(table);
  }
  if (d.unplaced.length) {
    box.append(el('p', 'is-error', `${d.unplaced.length} student${d.unplaced.length === 1 ? '' : 's'} can't be placed because the sections are full: `
      + `${d.unplaced.slice(0, 10).map((u) => u.name).join(', ')}${d.unplaced.length > 10 ? ` and ${d.unplaced.length - 10} more` : ''}. `
      + 'Raise a capacity or create another section, then distribute again.'));
  }
  submit.disabled = placed === 0;
  submit.textContent = placed ? `Assign ${placed} student${placed === 1 ? '' : 's'}` : 'Nothing to assign';
}

async function loadDistribution() {
  distribution = null;
  renderDistribution();
  try {
    distribution = await api.post('/api/admin/section-assign/plan', distributePayload());
    renderDistribution();
  } catch (error) {
    document.getElementById('distribute-preview').replaceChildren(el('p', 'is-error', error.message));
  }
}

function openDistribute() {
  distributeForm.reset();
  const f = distributeForm.elements;
  if (filters.programId) f.programId.value = filters.programId;
  if (filters.yearLevel) f.yearLevel.value = filters.yearLevel;
  f.termId.value = filters.termId;
  openStaticDialog(distributeDialog);
  loadDistribution();
}

async function submitDistribute(event) {
  event.preventDefault();
  if (!distribution) return;
  const button = document.getElementById('distribute-submit');
  setBusy(button, true, 'Assigning...');
  try {
    const result = await api.post('/api/admin/section-assign/distribute', distributePayload());
    distributeDialog.close();
    await loadSections();
    await showDialog({
      title: `${result.assigned} student${result.assigned === 1 ? '' : 's'} assigned.`,
      message: `${result.sections.map((s) => `${s.name}: ${s.assigned}`).join(' · ')}.`
        + `${result.unplaced ? ` ${result.unplaced} could not be placed because the sections are full.` : ''}`
        + ' Each student is now enrolled and was notified.',
      confirmText: 'Done',
    });
  } catch (error) {
    await showDialog({ title: 'No students were assigned.', message: error.message, confirmText: 'Close' });
    loadDistribution();
  } finally {
    setBusy(button, false);
  }
}

// ---------------- edit ----------------
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');
let before = null; // what the edit form showed when it opened (for "Save these changes?")

function openEdit() {
  if (!openSection) return;
  clearFieldErrors(editForm);
  editForm.elements.editName.value = openSection.name;
  editForm.elements.editCapacity.value = openSection.capacity;
  editForm.elements.isActive.checked = openSection.isActive;
  document.getElementById('edit-title').textContent = `Edit ${openSection.name}`;
  openStaticDialog(editDialog);
  before = snapshotForm(editForm);
  editForm.elements.editName.focus();
}

async function submitEdit(event) {
  event.preventDefault();
  clearFieldErrors(editForm);
  const payload = {
    name: editForm.elements.editName.value.trim(),
    capacity: Number(editForm.elements.editCapacity.value),
    isActive: editForm.elements.isActive.checked,
  };
  const missing = {};
  if (payload.name.length < 2) missing.editName = 'Section name is required.';
  if (!Number.isInteger(payload.capacity) || payload.capacity < 1 || payload.capacity > 200) missing.editCapacity = 'Capacity must be 1 to 200.';
  if (Object.keys(missing).length) {
    showFieldErrors(editForm, missing).focus();
    return;
  }
  if (!(await confirmChanges(editForm, before, { subject: `Section ${openSection.name}` }))) return;
  const button = document.getElementById('edit-submit');
  setBusy(button, true, 'Saving...');
  try {
    await api.patch(`/api/admin/sections/${openSection.id}`, payload);
    editDialog.close();
    await Promise.all([openPanel(openSection.id), loadSections()]);
  } catch (error) {
    await showError(error, editForm, { name: 'editName', capacity: 'editCapacity' });
  } finally {
    setBusy(button, false);
  }
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'sections' });
  try {
    await loadOptions();
  } catch (error) {
    await showError(error);
    return;
  }
  setupFilters();
  document.getElementById('create-button').addEventListener('click', openCreate);
  createForm.addEventListener('submit', submitCreate);
  document.getElementById('batch-button').addEventListener('click', openBatch);
  batchForm.addEventListener('submit', submitBatch);
  batchForm.addEventListener('input', (event) => {
    if (event.target.name === 'prefix') prefixTouched = true;
    schedulePlan();
  });
  batchForm.addEventListener('change', (event) => {
    if (event.target.name === 'programId' || event.target.name === 'yearLevel') suggestPrefix();
    schedulePlan();
  });
  assignForm.addEventListener('submit', submitAssign);
  document.getElementById('assign-all').addEventListener('change', toggleAll);
  document.getElementById('distribute-button').addEventListener('click', openDistribute);
  distributeForm.addEventListener('submit', submitDistribute);
  distributeForm.addEventListener('change', loadDistribution);
  document.getElementById('edit-button').addEventListener('click', openEdit);
  document.getElementById('schedule-button').addEventListener('click', () => {
    if (openSection) openSchedule(openSection.id);
  });
  editForm.addEventListener('submit', submitEdit);
  await loadSections();
}

main();