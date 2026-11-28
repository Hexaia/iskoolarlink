// frontend/js/admin/subjects.js
// Subjects tab of Class and Section Management:
//   - the course catalogue with search, filters and pages
//   - "+ Add subject" and "Edit →" in one dialog
// A subject with no program is general education (GE): any program of
// its department can schedule it.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const YEAR = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const SEMESTER = { first: 'First', second: 'Second', midyear: 'Midyear' };

const filters = { search: '', departmentId: '', programId: '', yearLevel: '', semester: '', page: 1 };
let departments = [];   // from /api/admin/departments, each with its programs
let editing = null;     // the subject open in the dialog (null = adding)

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
const formatUnits = (u) => (Number.isInteger(u) ? String(u) : u.toFixed(1));

// ---------------- filters ----------------
function fillFilterPrograms() {
  const select = document.getElementById('filter-program');
  const keep = select.value;
  select.replaceChildren(option('', 'All programs'), option('ge', 'General education'));
  departments
    .filter((d) => !filters.departmentId || String(d.id) === filters.departmentId)
    .forEach((d) => d.programs.forEach((p) => select.append(option(p.id, p.code))));
  select.value = [...select.options].some((o) => o.value === keep) ? keep : '';
  filters.programId = select.value;
}

function setupFilters() {
  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  let timer;
  form.addEventListener('input', (event) => {
    if (event.target.name !== 'search') return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      filters.search = event.target.value.trim();
      filters.page = 1;
      loadSubjects();
    }, 300);
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'search') return;
    filters[event.target.name] = event.target.value;
    if (event.target.name === 'departmentId') fillFilterPrograms();
    filters.page = 1;
    loadSubjects();
  });
}

// ---------------- table ----------------
function renderSubjects(data) {
  const body = document.getElementById('subjects');
  body.replaceChildren();
  document.getElementById('subjects-empty').hidden = data.subjects.length > 0;

  for (const s of data.subjects) {
    const tr = el('tr');
    const cls = s.isActive ? 'col-muted' : 'col-closed';
    const code = el('td', s.isActive ? 'col-name' : 'col-closed', s.code);
    if (!s.isActive) code.append(el('span', 'account-you', '(off)'));
    const edit = el('button', 'manage-link', 'Edit →');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Edit ${s.code}`);
    edit.addEventListener('click', () => openDialog(s));
    const action = el('td');
    action.append(edit);
    tr.append(
      code,
      el('td', cls, s.title),
      el('td', cls, formatUnits(s.units)),
      el('td', cls, s.programCode || `GE · ${s.departmentCode}`),
      el('td', cls, YEAR[s.yearLevel]),
      el('td', cls, SEMESTER[s.semester]),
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
    b.addEventListener('click', () => { filters.page = target; loadSubjects(); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pageCount, aria: 'Next page' });
}

async function loadSubjects() {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  try {
    const data = await api.get(`/api/admin/catalog/subjects?${params}`);
    filters.page = data.page;
    renderSubjects(data);
  } catch (error) {
    await showDialog({ title: 'Subjects could not load.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- add / edit dialog ----------------
const dialog = document.getElementById('subject-dialog');
const form = document.getElementById('subject-form');

function fillDialogPrograms(departmentId, selected = '') {
  const select = form.elements.programId;
  const dept = departments.find((d) => String(d.id) === String(departmentId));
  select.replaceChildren(option('', 'General education (any program)'));
  if (dept) dept.programs.forEach((p) => select.append(option(p.id, `${p.code} · ${p.name}`)));
  select.value = selected ? String(selected) : '';
}

function openDialog(subject = null) {
  editing = subject;
  form.reset();
  clearFieldErrors(form);
  const f = form.elements;
  document.getElementById('subject-title').textContent = subject ? `Edit ${subject.code}` : 'Add subject';
  document.getElementById('active-field').hidden = !subject;

  const note = document.getElementById('locked-note');
  note.hidden = !(subject && subject.classCount > 0);
  note.textContent = subject && subject.classCount > 0
    ? `Used by ${subject.classCount} class${subject.classCount === 1 ? '' : 'es'}: the code, units, program, year and semester can no longer change. The title and description can.`
    : '';

  if (subject) {
    f.code.value = subject.code;
    f.units.value = subject.units;
    f.title.value = subject.title;
    f.departmentId.value = subject.departmentId;
    fillDialogPrograms(subject.departmentId, subject.programId);
    f.yearLevel.value = subject.yearLevel;
    f.semester.value = subject.semester;
    f.description.value = subject.description || '';
    f.isActive.checked = subject.isActive;
  } else {
    // Start from the filters, so adding several BSIT subjects is quick.
    if (filters.departmentId) f.departmentId.value = filters.departmentId;
    fillDialogPrograms(f.departmentId.value, filters.programId !== 'ge' ? filters.programId : '');
    if (filters.yearLevel) f.yearLevel.value = filters.yearLevel;
    if (filters.semester) f.semester.value = filters.semester;
  }
  openStaticDialog(dialog);
  f.code.focus();
}

async function saveSubject(event) {
  event.preventDefault();
  clearFieldErrors(form);
  const f = form.elements;
  const payload = {
    code: f.code.value.trim(),
    title: f.title.value.trim(),
    units: Number(f.units.value),
    departmentId: Number(f.departmentId.value),
    programId: f.programId.value ? Number(f.programId.value) : null,
    yearLevel: Number(f.yearLevel.value),
    semester: f.semester.value,
    description: f.description.value.trim() || null,
  };
  if (editing) payload.isActive = f.isActive.checked;

  const missing = {};
  if (!/^[A-Za-z0-9 -]{2,20}$/.test(payload.code)) missing.code = 'Use 2 to 20 letters, numbers, spaces or dashes.';
  if (payload.title.length < 3) missing.title = 'Title must be at least 3 characters.';
  if (!(payload.units >= 0.5 && payload.units <= 10) || !Number.isInteger(payload.units * 2)) missing.units = 'Use 0.5 to 10, in half units.';
  if (Object.keys(missing).length) {
    showFieldErrors(form, missing).focus();
    return;
  }

  const button = document.getElementById('subject-submit');
  setBusy(button, true, 'Saving...');
  try {
    if (editing) await api.patch(`/api/admin/catalog/subjects/${editing.id}`, payload);
    else await api.post('/api/admin/catalog/subjects', payload);
    dialog.close();
    await loadSubjects();
  } catch (error) {
    const first = error.details ? showFieldErrors(form, error.details) : null;
    if (first) first.focus();
    else await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'sections' });
  try {
    ({ departments } = await api.get('/api/admin/departments'));
  } catch (error) {
    await showDialog({ title: 'Departments could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  const filterDept = document.getElementById('filter-department');
  const dialogDept = form.elements.departmentId;
  departments.forEach((d) => {
    filterDept.append(option(d.id, d.code));
    dialogDept.append(option(d.id, `${d.code} · ${d.name}`));
  });
  fillFilterPrograms();
  dialogDept.addEventListener('change', () => fillDialogPrograms(dialogDept.value));

  setupFilters();
  document.getElementById('add-button').addEventListener('click', () => openDialog());
  form.addEventListener('submit', saveSubject);
  await loadSubjects();
}

main();