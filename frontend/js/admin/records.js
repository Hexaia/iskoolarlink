// frontend/js/admin/records.js
// Official records (administrator): the Registrar's student records and
// admission records (freshmen), used to check student sign-ups.
//   - two tabs, each with search, a status filter and pages
//   - Import CSV: download template → choose file → preview → import
//   - + Add record / Edit: one record at a time
// Every check is done again by the server; this page only shows results.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 25;

const KIND = {
  students: {
    title: 'student record',
    hint: 'Continuing students and returnees sign up with a student number found here.',
    numberLabel: 'Student number',
    numberHint: 'Format 2026-00142. It can\'t be changed later.',
    columnsHint: 'Columns: student_number, last_name, first_name, middle_name, birth_date, program, status.',
    filters: [['', 'All statuses'], ['active', 'Active'], ['on_leave', 'On leave / not enrolled'], ['graduated', 'Graduated'], ['dismissed', 'Dismissed']],
    heads: ['Student number', 'Name', 'Birth date', 'Program', 'Status', 'Account', ''],
  },
  admissions: {
    title: 'admission record',
    hint: 'Admitted freshmen sign up with their control number. Only "Passed" can create an account.',
    numberLabel: 'Control number',
    numberHint: 'The admission reference or control number from the entrance exam. It can\'t be changed later.',
    columnsHint: 'Columns: control_number, last_name, first_name, middle_name, birth_date, program, academic_year, exam_result.',
    filters: [['', 'All results'], ['passed', 'Passed'], ['not_passed', 'Not passed']],
    heads: ['Control number', 'Name', 'Birth date', 'Program', 'Academic year', 'Exam result', 'Account', ''],
  },
};
const STATUS_LABEL = { active: 'Active', on_leave: 'On leave', graduated: 'Graduated', dismissed: 'Dismissed' };
const STATUS_BADGE = { active: 'badge-approved', on_leave: 'badge-pending', graduated: 'badge-neutral', dismissed: 'badge-rejected' };
const RESULT_LABEL = { passed: 'Passed', not_passed: 'Not passed' };
const PREVIEW_LABEL = { new: 'New', update: 'Will update', unchanged: 'No change', error: 'Problem' };

const state = { kind: 'students', q: '', filter: '', page: 1 };
let records = [];      // the rows on screen (for Edit)
let programs = [];     // [{ code, name }]
let editing = null;    // record being edited, or null when adding
let chosenFile = null; // the CSV being imported
let preview = null;    // the last preview result

// ---------------- helpers ----------------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const formatDate = (ymd) => (ymd
  ? new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric' })
  : '—');
const fullName = (r) => `${r.lastName}, ${r.firstName}${r.middleName ? ` ${r.middleName}` : ''}`;

async function showError(error, title = 'Something went wrong.') {
  await showDialog({ title, message: error.message, confirmText: 'Close' });
}

// ---------------- tabs ----------------
function selectTab(kind, focus = false) {
  state.kind = kind;
  state.q = '';
  state.filter = '';
  state.page = 1;
  document.querySelectorAll('.records-tabs [role="tab"]').forEach((tab) => {
    const on = tab.dataset.kind === kind;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && focus) tab.focus();
  });
  $('records-panel').setAttribute('aria-labelledby', `tab-${kind}`);
  $('panel-hint').textContent = KIND[kind].hint;
  $('filter-search').value = '';
  const select = $('filter-status');
  select.replaceChildren(...KIND[kind].filters.map(([value, label]) => {
    const option = el('option', '', label);
    option.value = value;
    return option;
  }));
  $('records-head').replaceChildren(...KIND[kind].heads.map((h) => {
    const th = el('th', '', h);
    th.scope = 'col';
    if (!h) th.append(el('span', 'visually-hidden', 'Action'));
    return th;
  }));
  loadRecords();
}

// ---------------- the table ----------------
function renderRow(r) {
  const tr = el('tr');
  const cell = (text, className) => tr.append(el('td', className, text));
  cell(r.number, 'col-number');
  cell(fullName(r));
  cell(formatDate(r.birthDate), 'col-muted');
  cell(r.programCode || '—', 'col-muted');
  if (state.kind === 'students') {
    const td = el('td');
    td.append(el('span', `badge ${STATUS_BADGE[r.status] || 'badge-neutral'}`, STATUS_LABEL[r.status] || r.status));
    tr.append(td);
  } else {
    cell(r.academicYear || '—', 'col-muted');
    const td = el('td');
    td.append(el('span', `badge ${r.examResult === 'passed' ? 'badge-approved' : 'badge-rejected'}`, RESULT_LABEL[r.examResult]));
    tr.append(td);
  }
  cell(r.hasAccount ? 'Has account' : '—', 'col-muted');
  const td = el('td');
  const edit = el('button', 'manage-link', 'Edit');
  edit.type = 'button';
  edit.setAttribute('aria-label', `Edit ${r.number}`);
  edit.addEventListener('click', () => openRecord(r));
  td.append(edit);
  tr.append(td);
  return tr;
}

function renderPager({ total, page, pages }) {
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  $('pager-count').textContent = total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${total} record${total === 1 ? '' : 's'}`;
  const nav = $('pager-pages');
  nav.replaceChildren();
  if (pages <= 1) return;
  const add = (label, target, { current = false, disabled = false, aria } = {}) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.disabled = disabled;
    if (aria) b.setAttribute('aria-label', aria);
    if (current) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => { state.page = target; loadRecords(); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  for (let p = start; p <= Math.min(pages, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pages, aria: 'Next page' });
}

let loadId = 0;
async function loadRecords() {
  const id = ++loadId;
  const params = new URLSearchParams({ page: String(state.page) });
  if (state.q) params.set('q', state.q);
  if (state.filter) params.set('filter', state.filter);
  let data;
  try {
    data = await api.get(`/api/admin/records/${state.kind}?${params}`);
  } catch (error) {
    await showError(error, 'The records could not load.');
    return;
  }
  if (id !== loadId) return; // a newer search is on its way
  records = data.records;
  $('records').replaceChildren(...records.map(renderRow));
  const empty = $('records-empty');
  empty.hidden = records.length > 0;
  empty.textContent = state.q || state.filter
    ? 'No matching records.'
    : `No ${KIND[state.kind].title}s yet. Use Import CSV or + Add record.`;
  const total = Object.values(data.counts).reduce((a, b) => a + b, 0);
  $(`count-${state.kind}`).textContent = `(${total})`;
  renderPager(data);
}

async function loadCounts() {
  // Fill the other tab's count too.
  for (const kind of Object.keys(KIND)) {
    if (kind === state.kind) continue;
    try {
      const data = await api.get(`/api/admin/records/${kind}?page=1`);
      $(`count-${kind}`).textContent = `(${Object.values(data.counts).reduce((a, b) => a + b, 0)})`;
    } catch { /* the count is only a hint */ }
  }
}

// ---------------- add / edit ----------------
function fillPrograms() {
  const select = $('rec-program');
  const none = el('option', '', 'Not specified');
  none.value = '';
  select.replaceChildren(none, ...programs.map((p) => {
    const option = el('option', '', `${p.code} – ${p.name}`);
    option.value = p.code;
    return option;
  }));
}

function openRecord(record = null) {
  editing = record;
  const kind = KIND[state.kind];
  const form = $('record-form');
  form.reset();
  clearFieldErrors(form);
  $('record-title').textContent = record ? `Edit ${kind.title}` : `Add ${kind.title}`;
  $('rec-number-label').textContent = kind.numberLabel;
  $('number-hint').textContent = record ? 'The number can\'t be changed. If it is wrong, add a new record.' : kind.numberHint;
  form.querySelectorAll('[data-for]').forEach((node) => { node.hidden = node.dataset.for !== state.kind; });

  const number = $('rec-number');
  number.readOnly = Boolean(record);
  if (record) {
    number.value = record.number;
    $('rec-last').value = record.lastName;
    $('rec-first').value = record.firstName;
    $('rec-middle').value = record.middleName || '';
    $('rec-birth').value = record.birthDate || '';
    $('rec-program').value = record.programCode || '';
    if (state.kind === 'students') $('rec-status').value = record.status;
    else {
      $('rec-result').value = record.examResult;
      $('rec-year').value = record.academicYear || '';
    }
  }
  openStaticDialog($('record-dialog'));
  (record ? $('rec-last') : number).focus();
}

$('record-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const data = Object.fromEntries(new FormData(form));
  const body = {
    number: data.number, lastName: data.lastName, firstName: data.firstName, middleName: data.middleName,
    birthDate: data.birthDate, program: data.program,
  };
  if (state.kind === 'students') body.status = data.status;
  else Object.assign(body, { examResult: data.examResult, academicYear: data.academicYear });

  const button = $('record-submit');
  setBusy(button, true, 'Saving...');
  try {
    if (editing) await api.put(`/api/admin/records/${state.kind}/${editing.id}`, body);
    else await api.post(`/api/admin/records/${state.kind}`, body);
    $('record-dialog').close();
    await loadRecords();
  } catch (error) {
    if (error.details) {
      const first = showFieldErrors(form, error.details);
      if (first) first.focus();
    } else {
      await showError(error, 'The record was not saved.');
    }
  } finally {
    setBusy(button, false);
  }
});

// ---------------- import ----------------
function openImport() {
  chosenFile = null;
  preview = null;
  const form = $('import-form');
  form.reset();
  clearFieldErrors(form);
  form.hidden = false;
  $('import-preview').hidden = true;
  const kind = KIND[state.kind];
  $('import-title').textContent = state.kind === 'students' ? 'Import student records' : 'Import admission records';
  $('template-link').href = `/api/admin/records/${state.kind}/template`;
  $('import-columns').textContent = `${kind.columnsHint} Birth dates may be 2005-03-14 or 3/14/2005. Program can be a code such as BSIT.`;
  openStaticDialog($('import-dialog'));
}

function renderPreview() {
  const { totals, rows } = preview;
  $('preview-file').textContent = `${chosenFile.name}: ${totals.rows} row${totals.rows === 1 ? '' : 's'} checked. Nothing has been saved yet.`;
  $('preview-totals').replaceChildren(...['new', 'update', 'unchanged', 'error'].map((k) => {
    const li = el('li', '', `${PREVIEW_LABEL[k]}: ${totals[k]}`);
    li.dataset.kind = k;
    return li;
  }));
  const onlyProblems = $('only-problems').checked;
  const shown = onlyProblems ? rows.filter((r) => r.status === 'error') : rows;
  $('preview-rows').replaceChildren(...shown.slice(0, 1000).map((r) => {
    const tr = el('tr');
    tr.append(el('td', '', r.line), el('td', '', r.number || '—'), el('td', '', r.name || '—'));
    const result = el('td', r.status === 'error' ? 'result-error' : '', r.status === 'error' ? `Problem: ${r.message}` : PREVIEW_LABEL[r.status]);
    tr.append(result);
    return tr;
  }));
  const count = totals.new + totals.update;
  const button = $('import-submit');
  button.textContent = count ? `Import ${count} record${count === 1 ? '' : 's'}` : 'Nothing to import';
  button.disabled = count === 0;
  $('preview-hint').textContent = [
    shown.length > 1000 ? 'Only the first 1,000 rows are listed here.' : '',
    totals.error ? 'Rows with problems will be skipped. Fix them in the file and import it again later; saved rows won\'t be duplicated.' : '',
  ].filter(Boolean).join(' ');
}

$('import-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const file = $('import-file').files[0];
  if (!file) {
    showFieldErrors(form, { file: 'Choose a CSV file.' });
    $('import-file').focus();
    return;
  }
  if (!/\.csv$/i.test(file.name)) {
    showFieldErrors(form, { file: 'Choose a .csv file. In Excel: File → Save As → CSV UTF-8.' });
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showFieldErrors(form, { file: 'The file is larger than 2 MB. Split it into smaller files.' });
    return;
  }
  const button = $('check-button');
  setBusy(button, true, 'Checking...');
  try {
    preview = await api.upload(`/api/admin/records/${state.kind}/preview`, file);
    chosenFile = file;
    $('only-problems').checked = preview.totals.error > 0;
    form.hidden = true;
    $('import-preview').hidden = false;
    renderPreview();
  } catch (error) {
    showFieldErrors(form, { file: error.message });
  } finally {
    setBusy(button, false);
  }
});

$('only-problems').addEventListener('change', renderPreview);

$('choose-again').addEventListener('click', () => {
  $('import-preview').hidden = true;
  $('import-form').hidden = false;
  $('import-form').reset();
  $('import-file').focus();
});

$('import-submit').addEventListener('click', async () => {
  const button = $('import-submit');
  setBusy(button, true, 'Importing...');
  try {
    const { totals } = await api.upload(`/api/admin/records/${state.kind}/import`, chosenFile);
    $('import-dialog').close();
    await showDialog({
      title: 'Records imported.',
      message: `${totals.new} new, ${totals.update} updated, ${totals.unchanged} unchanged${totals.error ? `, ${totals.error} skipped because of problems` : ''}.`,
      confirmText: 'Done',
    });
    state.page = 1;
    await loadRecords();
  } catch (error) {
    setBusy(button, false);
    await showError(error, 'The records were not imported.');
  }
});

// ---------------- start ----------------
async function main() {
    await initPortal({ role: 'admin', active: 'students' });
    renderStudentTabs('records');
  try {
    const { departments } = await api.get('/api/admin/departments');
    programs = departments.flatMap((d) => d.programs || []).map((p) => ({ code: p.code, name: p.name }));
  } catch { programs = []; }
  fillPrograms();

  document.querySelectorAll('.records-tabs [role="tab"]').forEach((tab) => {
    tab.addEventListener('click', () => selectTab(tab.dataset.kind));
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      selectTab(state.kind === 'students' ? 'admissions' : 'students', true);
    });
  });

  let timer;
  $('filter-search').addEventListener('input', (event) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = event.target.value.trim(); state.page = 1; loadRecords(); }, 300);
  });
  $('filters').addEventListener('submit', (event) => event.preventDefault());
  $('filter-status').addEventListener('change', (event) => { state.filter = event.target.value; state.page = 1; loadRecords(); });

  $('add-button').addEventListener('click', () => openRecord());
  $('import-button').addEventListener('click', openImport);

  selectTab('students');
  loadCounts();
}

main();