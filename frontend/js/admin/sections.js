// frontend/js/admin/sections.js
// Classes and sections (A06):
//   - filters (term, department, program, year), four stat cards,
//     the section directory with pages
//   - "+ Create section" (SECTION dialog)
//   - "Assign →" / "View →" opens the section panel (ASSIGN dialog):
//     seats, assign an approved student, students in the section
//   - "Edit section details": name, capacity, open/closed
// The server checks every rule again (capacity, matching program, ...).

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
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

  // Create-section form choices
  document.getElementById('create-program').replaceChildren(
    ...programs.map((p) => option(p.id, `${p.code} · ${shortProgram(p.name)}`))
  );
  document.getElementById('create-term').replaceChildren(...terms.map((t) => option(t.id, t.label)));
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

  // Assign form: only when the section is open, has seats, and someone is waiting.
  const select = assignForm.elements.enrollmentId;
  const submit = document.getElementById('assign-submit');
  const hint = document.getElementById('assign-hint');
  select.replaceChildren(...waiting.map((s) => option(s.enrollmentId, `${s.name} · ${s.studentNumber}`)));
  let reason = '';
  if (!section.isActive) reason = 'This section is closed. Reopen it in “Edit section details” to assign students.';
  else if (free === 0) reason = 'This section is full. Raise its capacity or use another section.';
  else if (!waiting.length) reason = 'No approved students are waiting for this section. Students appear here after their enrollment application is approved for this program, year level and term.';
  const canAssign = !reason;
  select.disabled = !canAssign;
  submit.disabled = !canAssign;
  if (!waiting.length) select.replaceChildren(option('', 'No students waiting'));
  hint.textContent = reason || 'Only approved, program-matched students can be assigned.';

  const list = document.getElementById('section-students');
  list.replaceChildren();
  if (!section.students.length) list.append(el('li', '', 'No students assigned yet.'));
  for (const s of section.students) {
    const li = el('li');
    li.append(el('span', '', s.name), el('span', '', s.studentNumber));
    list.append(li);
  }
}

async function submitAssign(event) {
  event.preventDefault();
  clearFieldErrors(assignForm);
  const enrollmentId = Number(assignForm.elements.enrollmentId.value);
  if (!enrollmentId) return;
  const chosen = assignForm.elements.enrollmentId.selectedOptions[0].textContent;
  const button = document.getElementById('assign-submit');
  setBusy(button, true, 'Assigning...');
  try {
    const result = await api.post(`/api/admin/sections/${openSection.id}/assign`, { enrollmentId });
    await showDialog({
      title: 'Student assigned.',
      message: `${chosen} is now enrolled in ${result.sectionName}. ${result.seatsLeft} seat${result.seatsLeft === 1 ? '' : 's'} left.`,
      confirmText: 'Done',
    });
    await Promise.all([openPanel(openSection.id), loadSections()]);
  } catch (error) {
    await showError(error, assignForm);
    await openPanel(openSection.id); // seats may have changed
  } finally {
    setBusy(button, false);
  }
}

// ---------------- edit ----------------
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');

function openEdit() {
  if (!openSection) return;
  clearFieldErrors(editForm);
  editForm.elements.editName.value = openSection.name;
  editForm.elements.editCapacity.value = openSection.capacity;
  editForm.elements.isActive.checked = openSection.isActive;
  document.getElementById('edit-title').textContent = `Edit ${openSection.name}`;
  openStaticDialog(editDialog);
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
  assignForm.addEventListener('submit', submitAssign);
  document.getElementById('edit-button').addEventListener('click', openEdit);
    document.getElementById('schedule-button').addEventListener('click', () => {
    if (openSection) openSchedule(openSection.id);
  });
  editForm.addEventListener('submit', submitEdit);
  await loadSections();
}

main();