// frontend/js/admin/subjects.js
// Subjects tab of Class and Section Management:
//   - the course catalogue with search, filters and pages
//   - two views: List, and Curriculum (one program's subjects grouped by
//     year and semester, with unit and hour totals)
//   - checkboxes + bulk changes: year/semester, program, switch off/on
//   - "+ Add subject" and "Edit →" in one dialog, with lecture and
//     laboratory units, and "Save and add another" (keeps the department,
//     program, year, semester and units, so only code and title change)
// A subject with no program is general education (GE): any program of
// its department can schedule it.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';
import { createGrid, setupGridDialog, YEAR_CHOICES, matchYearLevel } from '/js/core/grid.js';

const YEAR = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const SEMESTER = { first: 'First', second: 'Second', midyear: 'Midyear' };

const filters = { search: '', departmentId: '', programId: '', yearLevel: '', semester: '', page: 1 };
let departments = [];   // from /api/admin/departments, each with its programs
let editing = null;     // the subject open in the dialog (null = adding)
let before = null;      // what the form showed when it opened (for "Save these changes?")
let hours = { lecture: 1, laboratory: 3 }; // contact hours per unit (Settings)
let view = 'list';      // 'list' or 'curriculum'
let pageSubjects = [];  // the subjects shown on this page
const selected = new Map(); // id -> code, kept while moving between pages
let bulkAction = null;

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
    refresh();
  });
}

function refresh() {
  if (view === 'curriculum') loadCurriculum();
  else loadSubjects();
}

// ---------------- table ----------------
function renderSubjects(data) {
  const body = document.getElementById('subjects');
  body.replaceChildren();
  document.getElementById('subjects-empty').hidden = data.subjects.length > 0;

  pageSubjects = data.subjects;
  for (const s of data.subjects) {
    const tr = el('tr');
    const cls = s.isActive ? 'col-muted' : 'col-closed';
    const box = el('input', 'subject-check');
    box.type = 'checkbox';
    box.checked = selected.has(s.id);
    box.setAttribute('aria-label', `Select ${s.code}`);
    box.addEventListener('change', () => {
      if (box.checked) selected.set(s.id, s.code); else selected.delete(s.id);
      updateBulkBar();
    });
    const pick = el('td', 'check-col');
    pick.append(box);
    const code = el('td', s.isActive ? 'col-name' : 'col-closed', s.code);
    if (!s.isActive) code.append(el('span', 'account-you', '(off)'));
    const edit = el('button', 'manage-link', 'Edit →');
    edit.type = 'button';
    edit.setAttribute('aria-label', `Edit ${s.code}`);
    edit.addEventListener('click', () => openDialog(s));
    const action = el('td');
    action.append(edit);
    tr.append(
      pick,
      code,
      el('td', cls, s.title),
      el('td', cls, s.labUnits
        ? `${formatUnits(s.units)} (${formatUnits(s.lecUnits)} lec + ${formatUnits(s.labUnits)} lab)`
        : formatUnits(s.units)),
      el('td', cls, s.programCode || `GE · ${s.departmentCode}`),
      el('td', cls, YEAR[s.yearLevel]),
      el('td', cls, SEMESTER[s.semester]),
      action
    );
    body.append(tr);
  }
  renderPager(data);
  updateBulkBar();
}

// ---------------- bulk changes ----------------
function updateBulkBar() {
  const n = selected.size;
  document.getElementById('bulk-bar').hidden = n === 0;
  document.getElementById('bulk-count').textContent = `${n} subject${n === 1 ? '' : 's'} selected`;
  const pageBox = document.getElementById('select-page');
  const onPage = pageSubjects.filter((s) => selected.has(s.id)).length;
  pageBox.checked = pageSubjects.length > 0 && onPage === pageSubjects.length;
  pageBox.indeterminate = onPage > 0 && onPage < pageSubjects.length;
}

const bulkDialog = document.getElementById('bulk-dialog');
const bulkForm = document.getElementById('bulk-form');
const BULK_TEXT = {
  place: ['Change year and semester', 'Subjects already used by a class keep their place and will be skipped.'],
  program: ['Move to another program', 'Choose a program of the same department, or general education. Subjects already used by a class are skipped.'],
  deactivate: ['Switch off subjects', 'They stay in old schedules and grades, but can no longer be added to new sections.'],
  activate: ['Switch on subjects', 'They can be added to new sections again.'],
};

function openBulk(action) {
  bulkAction = action;
  const n = selected.size;
  const [title, text] = BULK_TEXT[action];
  document.getElementById('bulk-title').textContent = `${title} (${n})`;
  document.getElementById('bulk-text').textContent = `${[...selected.values()].slice(0, 8).join(', ')}${n > 8 ? ` and ${n - 8} more` : ''}. ${text}`;
  document.getElementById('bulk-place').hidden = action !== 'place';
  document.getElementById('bulk-program-field').hidden = action !== 'program';
  if (action === 'place') {
    if (filters.yearLevel) bulkForm.elements.yearLevel.value = filters.yearLevel;
    if (filters.semester) bulkForm.elements.semester.value = filters.semester;
  }
  if (action === 'program') {
    const select = bulkForm.elements.programId;
    select.replaceChildren(option('', 'General education (no program)'));
    departments.forEach((d) => d.programs.forEach((pr) => select.append(option(pr.id, `${pr.code} · ${pr.name}`))));
  }
  openStaticDialog(bulkDialog);
}

async function submitBulk(event) {
  event.preventDefault();
  const button = document.getElementById('bulk-submit');
  const payload = { ids: [...selected.keys()], action: bulkAction };
  if (bulkAction === 'place') {
    payload.yearLevel = Number(bulkForm.elements.yearLevel.value);
    payload.semester = bulkForm.elements.semester.value;
  }
  if (bulkAction === 'program') payload.programId = bulkForm.elements.programId.value ? Number(bulkForm.elements.programId.value) : null;
  setBusy(button, true, 'Applying...');
  try {
    const result = await api.post('/api/admin/subject-tools/bulk', payload);
    bulkDialog.close();
    selected.clear();
    await loadSubjects();
    await showDialog({
      title: `${result.updated} subject${result.updated === 1 ? '' : 's'} changed${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.`,
      message: result.skipped.length
        ? `Skipped: ${result.skipped.map((s) => `${s.code} (${s.reason})`).join('; ')}.`
        : 'All selected subjects were updated.',
      confirmText: 'Done',
    });
  } catch (error) {
    await showDialog({ title: 'Nothing was changed.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

function renderSubjectsChecks() {
  document.querySelectorAll('#subjects .subject-check').forEach((box, i) => {
    box.checked = selected.has(pageSubjects[i].id);
  });
  updateBulkBar();
}

// ---------------- curriculum view ----------------
async function loadCurriculum() {
  const empty = document.getElementById('curriculum-empty');
  const box = document.getElementById('curriculum');
  box.replaceChildren();
  if (!filters.programId || filters.programId === 'ge') {
    empty.textContent = 'Choose a program in the filters above to see its curriculum.';
    empty.hidden = false;
    return;
  }
  let data;
  try {
    data = await api.get(`/api/admin/subject-tools/curriculum/${filters.programId}`);
  } catch (error) {
    await showDialog({ title: 'The curriculum could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  const groups = data.groups.filter((g) => (!filters.yearLevel || String(g.yearLevel) === filters.yearLevel)
    && (!filters.semester || g.semester === filters.semester));
  empty.textContent = `${data.program.code} has no active subjects${filters.yearLevel || filters.semester ? ' for these filters' : ' yet'}.`;
  empty.hidden = groups.length > 0;

  for (const g of groups) {
    const card = el('section', 'curriculum-term');
    card.append(el('h3', '', `${YEAR[g.yearLevel]} year · ${g.semesterLabel}`));
    const table = el('table');
    const head = el('thead');
    const hr = el('tr');
    ['Code', 'Title', 'Units', 'Lec', 'Lab', 'Hours'].forEach((h, i) => {
      const th = el('th', i >= 2 ? 'num' : '', h);
      th.scope = 'col';
      hr.append(th);
    });
    head.append(hr);
    const body = el('tbody');
    for (const s of g.subjects) {
      const tr = el('tr');
      const code = el('td', '', s.code);
      if (s.isGe) code.append(el('span', 'curriculum-ge', 'GE'));
      tr.append(code, el('td', '', s.title), el('td', 'num', formatUnits(s.units)),
        el('td', 'num', formatUnits(s.lecUnits)), el('td', 'num', formatUnits(s.labUnits)), el('td', 'num', formatUnits(s.hours)));
      body.append(tr);
    }
    const foot = el('tfoot');
    const fr = el('tr');
    const label = el('td', '', `${g.subjects.length} subject${g.subjects.length === 1 ? '' : 's'}`);
    label.colSpan = 2;
    const lec = g.subjects.reduce((a, s) => a + s.lecUnits, 0);
    const lab = g.subjects.reduce((a, s) => a + s.labUnits, 0);
    fr.append(label, el('td', 'num', formatUnits(g.units)), el('td', 'num', formatUnits(lec)),
      el('td', 'num', formatUnits(lab)), el('td', 'num', formatUnits(g.hours)));
    foot.append(fr);
    table.append(head, body, foot);
    card.append(table);
    box.append(card);
  }
}

function setView(next) {
  view = next;
  document.getElementById('view-list').setAttribute('aria-pressed', String(view === 'list'));
  document.getElementById('view-curriculum').setAttribute('aria-pressed', String(view === 'curriculum'));
  document.getElementById('list-view').hidden = view !== 'list';
  document.getElementById('curriculum-view').hidden = view !== 'curriculum';
  refresh();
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
    if (data.hours) hours = data.hours;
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

/** "Total: 3 units · 5 hours a week" under the unit boxes. */
function updateTotal() {
  const f = form.elements;
  const lec = Number(f.lecUnits.value) || 0;
  const lab = Number(f.labUnits.value) || 0;
  const total = lec + lab;
  const perWeek = lec * hours.lecture + lab * hours.laboratory;
  document.getElementById('units-total').textContent =
    `Total: ${formatUnits(total)} unit${total === 1 ? '' : 's'} · ${formatUnits(perWeek)} hours a week `
    + `(${hours.lecture} per lecture unit, ${hours.laboratory} per lab unit)`;
}

function openDialog(subject = null) {
  editing = subject;
  form.reset();
  clearFieldErrors(form);
  document.getElementById('saved-note').hidden = true;
  document.getElementById('subject-another').hidden = Boolean(subject);
  const f = form.elements;
  document.getElementById('subject-title').textContent = subject ? `Edit ${subject.code}` : 'Add subject';
  document.getElementById('active-field').hidden = !subject;

  const note = document.getElementById('locked-note');
  note.hidden = !(subject && subject.classCount > 0);
  note.textContent = subject && subject.classCount > 0
    ? `Used by ${subject.classCount} class${subject.classCount === 1 ? '' : 'es'}: the code, total units, program, year and semester can no longer change. The title, description and the lecture/lab split can.`
    : '';

  if (subject) {
    f.code.value = subject.code;
    f.lecUnits.value = subject.lecUnits;
    f.labUnits.value = subject.labUnits;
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
  updateTotal();
  openStaticDialog(dialog);
  before = snapshotForm(form);
  f.code.focus();
}

async function saveSubject(event) {
  event.preventDefault();
  clearFieldErrors(form);
  const another = !editing && event.submitter && event.submitter.id === 'subject-another';
  const f = form.elements;
  const payload = {
    code: f.code.value.trim(),
    title: f.title.value.trim(),
    lecUnits: Number(f.lecUnits.value),
    labUnits: Number(f.labUnits.value),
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
  const total = payload.lecUnits + payload.labUnits;
  if (!(payload.lecUnits >= 0) || !Number.isInteger(payload.lecUnits * 2)) missing.lecUnits = 'Use 0 or more, in half units.';
  if (!(payload.labUnits >= 0) || !Number.isInteger(payload.labUnits * 2)) missing.labUnits = 'Use 0 or more, in half units.';
  if (!missing.lecUnits && !missing.labUnits && !(total >= 0.5 && total <= 10)) missing.lecUnits = 'Lecture and lab units together must be 0.5 to 10.';
  if (Object.keys(missing).length) {
    showFieldErrors(form, missing).focus();
    return;
  }

  if (editing && !(await confirmChanges(form, before, { subject: `${editing.code} · ${editing.title}` }))) return;
  const button = another ? document.getElementById('subject-another') : document.getElementById('subject-submit');
  setBusy(button, true, 'Saving...');
  try {
    if (editing) await api.patch(`/api/admin/catalog/subjects/${editing.id}`, payload);
    else await api.post('/api/admin/catalog/subjects', payload);
    if (view === 'curriculum') loadCurriculum();
    if (another) {
      // Keep everything except the code, title and description.
      f.code.value = '';
      f.title.value = '';
      f.description.value = '';
      const note = document.getElementById('saved-note');
      note.textContent = `Saved ${payload.code.toUpperCase()}. Add the next one.`;
      note.hidden = false;
      f.code.focus();
      loadSubjects();
      return;
    }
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

// ---------------- import (CSV) ----------------
const PREVIEW_LABEL = { new: 'New', update: 'Will update', unchanged: 'No change', error: 'Problem' };
const importDialog = document.getElementById('import-dialog');
const importForm = document.getElementById('import-form');
let chosenFile = null; // the CSV being imported
let preview = null;    // the last preview result

function openImport() {
  chosenFile = null;
  preview = null;
  importForm.reset();
  clearFieldErrors(importForm);
  importForm.hidden = false;
  document.getElementById('import-preview').hidden = true;
  openStaticDialog(importDialog);
}

function renderPreview() {
  const { totals, rows } = preview;
  document.getElementById('preview-file').textContent =
    `${chosenFile.name}: ${totals.rows} row${totals.rows === 1 ? '' : 's'} checked. Nothing has been saved yet.`;
  document.getElementById('preview-totals').replaceChildren(...['new', 'update', 'unchanged', 'error'].map((k) => {
    const li = el('li', '', `${PREVIEW_LABEL[k]}: ${totals[k]}`);
    li.dataset.kind = k;
    return li;
  }));
  const onlyProblems = document.getElementById('only-problems').checked;
  const shown = onlyProblems ? rows.filter((r) => r.status === 'error') : rows;
  document.getElementById('preview-rows').replaceChildren(...shown.map((r) => {
    const tr = el('tr');
    const text = r.status === 'error'
      ? `Problem: ${r.message}`
      : `${PREVIEW_LABEL[r.status]}${r.message ? ` (${r.message})` : ''}`;
    tr.append(el('td', '', r.line), el('td', '', r.code || '—'), el('td', '', r.title || '—'),
      el('td', r.status === 'error' ? 'result-error' : '', text));
    return tr;
  }));
  const count = totals.new + totals.update;
  const button = document.getElementById('import-submit');
  button.textContent = count ? `Import ${count} subject${count === 1 ? '' : 's'}` : 'Nothing to import';
  button.disabled = count === 0;
  document.getElementById('preview-hint').textContent = totals.error
    ? 'Rows with problems will be skipped. Fix them in the file and import it again later; saved subjects won\'t be duplicated.'
    : '';
}

async function checkFile(event) {
  event.preventDefault();
  clearFieldErrors(importForm);
  const input = document.getElementById('import-file');
  const file = input.files[0];
  if (!file) { showFieldErrors(importForm, { file: 'Choose a CSV file.' }); input.focus(); return; }
  if (!/\.csv$/i.test(file.name)) { showFieldErrors(importForm, { file: 'Choose a .csv file. In Excel: File → Save As → CSV UTF-8.' }); return; }
  if (file.size > 2 * 1024 * 1024) { showFieldErrors(importForm, { file: 'The file is larger than 2 MB. Split it into smaller files.' }); return; }
  const button = document.getElementById('check-button');
  setBusy(button, true, 'Checking...');
  try {
    preview = await api.upload('/api/admin/subject-tools/import/preview', file);
    chosenFile = file;
    document.getElementById('only-problems').checked = preview.totals.error > 0;
    importForm.hidden = true;
    document.getElementById('import-preview').hidden = false;
    renderPreview();
  } catch (error) {
    showFieldErrors(importForm, { file: error.message });
  } finally {
    setBusy(button, false);
  }
}

async function runImport() {
  const button = document.getElementById('import-submit');
  setBusy(button, true, 'Importing...');
  try {
    const { totals } = await api.upload('/api/admin/subject-tools/import', chosenFile);
    importDialog.close();
    await showDialog({
      title: 'Subjects imported.',
      message: `${totals.new} new, ${totals.update} updated, ${totals.unchanged} unchanged${totals.error ? `, ${totals.error} skipped because of problems` : ''}.`,
      confirmText: 'Done',
    });
    filters.page = 1;
    refresh();
  } catch (error) {
    await showDialog({ title: 'The subjects were not imported.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

// ---------------- type in a table (spreadsheet-like) ----------------
// Checked and saved through the same preview/import as a CSV file, so the
// rules are the same. What was typed stays when the dialog is closed.
let subjectGrid = null;
let gridEditor = null;

/** Pasted "1", "1st", "First semester" → 'first' (undefined if unreadable). */
function matchSemester(text) {
  const t = String(text).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!t) return '';
  if (/^(1|1st|first)/.test(t)) return 'first';
  if (/^(2|2nd|second)/.test(t)) return 'second';
  if (/^(3|mid|summer)/.test(t)) return 'midyear';
  return undefined;
}

function openGrid() {
  if (!subjectGrid) {
    subjectGrid = createGrid({
      label: 'Subjects',
      columns: [
        { key: 'code', heading: 'code', label: 'Code', width: 110, field: 'code', aliases: ['subject_code', 'course_code'] },
        { key: 'title', heading: 'title', label: 'Descriptive title', width: 260, aliases: ['descriptive_title', 'subject_title', 'course_title'] },
        { key: 'lecUnits', heading: 'lec_units', label: 'Lec units', width: 80, placeholder: '3', aliases: ['lec', 'lecture_units'] },
        { key: 'labUnits', heading: 'lab_units', label: 'Lab units', width: 80, placeholder: '0', aliases: ['lab', 'laboratory_units'] },
        {
          key: 'department', heading: 'department', label: 'Department', width: 110, aliases: ['department_code', 'dept'],
          options: [['', '—'], ...departments.map((d) => [d.code, d.code])],
        },
        {
          key: 'program', heading: 'program', label: 'Program', width: 110, aliases: ['program_code'],
          options: [['', '— (GE)'], ...departments.flatMap((d) => d.programs.map((p) => [p.code, p.code]))],
        },
        { key: 'yearLevel', heading: 'year_level', label: 'Year level', width: 90, options: YEAR_CHOICES, match: matchYearLevel, aliases: ['year', 'yr'] },
        {
          key: 'semester', heading: 'semester', label: 'Semester', width: 110, match: matchSemester, aliases: ['sem', 'term'],
          options: [['', '—'], ['first', '1st sem'], ['second', '2nd sem'], ['midyear', 'Midyear']],
        },
        { key: 'description', heading: 'description', label: 'Description', width: 220, aliases: ['notes'] },
      ],
    });
  }
  if (!gridEditor) gridEditor = setupGridDialog(document.getElementById('grid-dialog'));
  gridEditor.open({
    grid: subjectGrid,
    title: 'Type subjects',
    hint: 'Type, or copy rows from Excel or Google Sheets and paste them here (Ctrl+V). A copied heading row is matched automatically. '
      + 'Leave Program blank for general education subjects. Press Check to see problems before saving: nothing is saved until you press Save, '
      + 'and a code that is already saved is updated, not duplicated.',
    previewUrl: '/api/admin/subject-tools/import/preview',
    importUrl: '/api/admin/subject-tools/import',
    fileName: 'typed-subjects.csv',
    noun: 'subject',
    onSaved: () => { filters.page = 1; refresh(); },
  });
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
  form.elements.lecUnits.addEventListener('input', updateTotal);
  form.elements.labUnits.addEventListener('input', updateTotal);

  setupFilters();
  document.getElementById('add-button').addEventListener('click', () => openDialog());
  form.addEventListener('submit', saveSubject);
  document.getElementById('view-list').addEventListener('click', () => setView('list'));
  document.getElementById('view-curriculum').addEventListener('click', () => setView('curriculum'));
  document.getElementById('select-page').addEventListener('change', (event) => {
    pageSubjects.forEach((s) => { if (event.target.checked) selected.set(s.id, s.code); else selected.delete(s.id); });
    renderSubjectsChecks();
  });
  document.querySelectorAll('[data-bulk]').forEach((b) => b.addEventListener('click', () => openBulk(b.dataset.bulk)));
  document.getElementById('bulk-clear').addEventListener('click', () => { selected.clear(); renderSubjectsChecks(); });
  bulkForm.addEventListener('submit', submitBulk);
  document.getElementById('import-button').addEventListener('click', openImport);
  document.getElementById('grid-button').addEventListener('click', openGrid);
  importForm.addEventListener('submit', checkFile);
  document.getElementById('only-problems').addEventListener('change', renderPreview);
  document.getElementById('choose-again').addEventListener('click', () => {
    document.getElementById('import-preview').hidden = true;
    importForm.hidden = false;
    importForm.reset();
    document.getElementById('import-file').focus();
  });
  document.getElementById('import-submit').addEventListener('click', runImport);
  await loadSubjects();
}

main();