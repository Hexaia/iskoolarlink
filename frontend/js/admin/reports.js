// frontend/js/admin/reports.js
// Reports page: pick a term, filter or search each report, download it as a PDF.
// Revision 12: each report has its own dropdowns and search, and its PDF link
// carries the same filters, so the PDF is exactly what the page shows.
// The PDFs are built on the server (GET .../pdf); the download links are
// plain links, so the browser saves the file with its own name.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const $ = (id) => document.getElementById(id);
const BASE = '/api/admin/reports';
const YEARS = [[1, '1st year'], [2, '2nd year'], [3, '3rd year'], [4, '4th year']];
const SEMESTER_WORD = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
const num = (value) => el('td', 'num', value);
const th = (text, className) => { const c = el('th', className, text); c.scope = 'col'; return c; };
const emptyRow = (cols, text) => { const td = el('td', 'col-muted', text); td.colSpan = cols; const tr = el('tr'); tr.append(td); return tr; };
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

let termId = '';
let options = null; // terms, departments, programs, sections of the term

/** The filled-in fields of a filter form as a query string (with the term). */
function queryOf(form, extra = {}) {
  const params = new URLSearchParams();
  if (termId) params.set('termId', termId);
  for (const field of form.elements) {
    if (!field.name || field.name === 'sectionId') continue;
    const value = field.value.trim();
    if (value) params.set(field.name, value);
  }
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  return params.toString();
}

/** "Showing 2 of 4 departments" when something is filtered out. */
function showCount(id, shown, count, word) {
  const note = $(id);
  note.hidden = shown === count;
  note.textContent = `Showing ${shown} of ${plural(count, word)}.`;
}

// ---------------- dropdown contents ----------------
function fillSelect(select, items, anyText) {
  const keep = select.value;
  select.replaceChildren(new Option(anyText, ''));
  for (const [value, text] of items) select.append(new Option(text, value));
  select.value = [...select.options].some((o) => o.value === keep) ? keep : '';
}
function fillYears() {
  document.querySelectorAll('[data-year-select]').forEach((s) => fillSelect(s, YEARS, 'All year levels'));
}
function fillDepartments() {
  const items = options.departments.map((d) => [d.id, `${d.code} · ${d.name}`]);
  document.querySelectorAll('[data-department-select]').forEach((s) => fillSelect(s, items, 'All departments'));
}
/** Program dropdown limited to the chosen department. */
function fillPrograms(select, departmentId) {
  const list = options.programs.filter((p) => !departmentId || String(p.departmentId) === String(departmentId));
  fillSelect(select, list.map((p) => [p.id, `${p.code} · ${p.name}`]), 'All programs');
}

// ---------------- 1. per department ----------------
async function loadDepartments() {
  const query = queryOf($('dept-filters'));
  const r = await api.get(`${BASE}/departments?${query}`);
  const body = $('dept-rows');
  body.replaceChildren();
  for (const d of r.departments) {
    const name = el('td', 'col-name');
    name.append(el('span', 'code', d.code), document.createTextNode(d.name));
    const tr = el('tr');
    tr.append(num(d.rank), name, num(d.enrolled), num(d.awaitingSection), num(d.total), num(`${d.share.toFixed(1)}%`));
    body.append(tr);
  }
  if (!r.departments.length) body.append(emptyRow(6, r.count ? 'No department matches these filters.' : 'No departments yet.'));
  const tr = el('tr');
  tr.append(el('td'), el('td', '', r.shown < r.count ? `Total (${r.shown} of ${r.count})` : 'Total'),
    num(r.totals.enrolled), num(r.totals.awaitingSection), num(r.totals.total), num(`${r.totals.share.toFixed(1)}%`));
  $('dept-total').replaceChildren(tr);
  showCount('dept-count', r.shown, r.count, 'department');
  $('dept-pdf').href = `${BASE}/departments/pdf?${query}`;
}

// ---------------- 2. per program ----------------
async function loadPrograms() {
  const query = queryOf($('prog-filters'));
  const r = await api.get(`${BASE}/programs?${query}`);
  const head = $('prog-head');
  head.replaceChildren(th('Program'), ...r.years.map((y) => th(`Year ${y}`, 'num')), th('Total', 'num'));

  const body = $('prog-rows');
  body.replaceChildren();
  for (const d of r.departments) {
    const group = el('tr', 'group');
    const name = el('td');
    name.append(el('span', 'code', d.code), document.createTextNode(d.name));
    group.append(name, ...r.years.map((y) => num(d.byYear[y])), num(d.total));
    body.append(group);
    for (const p of d.programs) {
      const cell = el('td', 'indent');
      cell.append(el('span', 'code', p.code), document.createTextNode(p.name));
      const tr = el('tr');
      tr.append(cell, ...r.years.map((y) => num(p.byYear[y])), num(p.total));
      body.append(tr);
    }
  }
  if (!r.departments.length) body.append(emptyRow(r.years.length + 2, r.count ? 'No program matches these filters.' : 'No programs yet.'));
  const tr = el('tr');
  tr.append(el('td', '', 'Total'), ...r.years.map((y) => num(r.totals.byYear[y])), num(r.totals.total));
  $('prog-total').replaceChildren(tr);
  showCount('prog-count', r.shown, r.count, 'program');
  $('prog-pdf').href = `${BASE}/programs/pdf?${query}`;
}

// ---------------- 3. class list ----------------
/** The Section dropdown, narrowed by department, program and year level. */
function fillSections() {
  const form = $('sec-filters');
  const dept = form.elements.departmentId.value;
  const prog = form.elements.programId.value;
  const year = form.elements.yearLevel.value;
  const list = options.sections.filter((s) => (!dept || String(s.departmentId) === dept)
    && (!prog || String(s.programId) === prog) && (!year || String(s.yearLevel) === year));
  const select = $('section');
  const keep = select.value;
  select.replaceChildren();
  if (!list.length) {
    select.append(new Option(options.sections.length ? 'No section matches' : 'No sections in this term', ''));
    select.disabled = true;
  } else {
    select.disabled = false;
    select.append(new Option(`Choose a section (${list.length})`, ''));
    for (const s of list) {
      // "BSCS 1-A", not "BSCS BSCS 1-A", when the section name already starts with the program code.
      const name = s.name.toUpperCase().startsWith(s.programCode.toUpperCase()) ? s.name : `${s.programCode} ${s.name}`;
      select.append(new Option(`${name} · Year ${s.yearLevel} · ${plural(s.students, 'student')}`, s.id));
    }
    if (list.some((s) => String(s.id) === keep)) select.value = keep;
  }
}

async function showSection() {
  const id = $('section').value;
  $('sec-pdf').hidden = !id;
  $('sec-wrap').hidden = true;
  $('sec-empty').hidden = true;
  $('sec-count').hidden = true;
  $('sec-q').disabled = !id;
  if (!id) {
    $('sec-sub').textContent = 'Students seated in one section, with a signature column for printing.';
    return;
  }
  const q = $('sec-q').value.trim();
  const query = q ? `?q=${encodeURIComponent(q)}` : '';
  const r = await api.get(`${BASE}/sections/${id}${query}`);
  const s = r.section;
  $('sec-sub').textContent = `${s.programName} · ${s.yearWord} · ${r.count} of ${s.capacity} seats`;
  $('sec-pdf').href = `${BASE}/sections/${id}/pdf${query}`;
  const body = $('sec-rows');
  body.replaceChildren();
  for (const st of r.students) {
    const name = [st.lastName, ', ', st.firstName, st.middleName ? ` ${st.middleName}` : ''].join('');
    const tr = el('tr');
    tr.append(num(st.no), el('td', 'col-muted', st.studentNumber || '—'), el('td', 'col-name', name),
      el('td', 'col-muted', st.gender || '—'), el('td', 'col-muted', st.email));
    body.append(tr);
  }
  $('sec-wrap').hidden = !r.students.length;
  $('sec-empty').hidden = Boolean(r.students.length);
  $('sec-empty').textContent = r.count
    ? 'No student in this section matches the search.'
    : 'No students are assigned to this section yet. The PDF will show an empty list.';
  if (q) showCount('sec-count', r.students.length, r.count, 'student');
}

// ---------------- 4. enrolled students ----------------
let studentPage = 1;

async function loadStudents() {
  const form = $('stud-filters');
  const query = queryOf(form);
  const r = await api.get(`${BASE}/students?${query}&page=${studentPage}`);
  studentPage = r.page;
  const body = $('stud-rows');
  body.replaceChildren();
  r.students.forEach((st, i) => {
    const name = `${st.lastName}, ${st.firstName}${st.middleName ? ` ${st.middleName}` : ''}`;
    const section = st.section
      ? el('td', st.section === 'Irregular' ? 'col-muted' : '', st.section)
      : el('td', 'col-muted', 'Waiting');
    const link = el('a', 'col-name', name);
    link.href = `/pages/admin/student.html?id=${st.studentId}`;
    const nameCell = el('td');
    nameCell.append(link);
    const tr = el('tr');
    tr.append(num((r.page - 1) * r.pageSize + i + 1), el('td', 'col-muted', st.studentNumber || '—'), nameCell,
      el('td', '', st.programCode), el('td', 'col-muted', YEARS[st.yearLevel - 1] ? YEARS[st.yearLevel - 1][1] : `Year ${st.yearLevel}`),
      section);
    body.append(tr);
  });
  if (!r.students.length) body.append(emptyRow(6, 'No enrolled student matches these filters.'));

  const from = r.total ? (r.page - 1) * r.pageSize + 1 : 0;
  const to = Math.min(r.page * r.pageSize, r.total);
  $('stud-count').textContent = r.total ? `Showing ${from}–${to} of ${plural(r.total, 'student')}` : 'Showing 0 students';
  const nav = $('stud-pages');
  nav.replaceChildren();
  if (r.pages > 1) {
    const add = (label, target, { current = false, disabled = false, aria } = {}) => {
      const b = el('button', '', label);
      b.type = 'button';
      b.disabled = disabled;
      if (aria) b.setAttribute('aria-label', aria);
      if (current) b.setAttribute('aria-current', 'page');
      b.addEventListener('click', () => { studentPage = target; run(loadStudents); });
      nav.append(b);
    };
    add('‹', r.page - 1, { disabled: r.page === 1, aria: 'Previous page' });
    const start = Math.max(1, Math.min(r.page - 2, r.pages - 4));
    for (let p = start; p <= Math.min(r.pages, start + 4); p += 1) add(String(p), p, { current: p === r.page, aria: `Page ${p}` });
    add('›', r.page + 1, { disabled: r.page === r.pages, aria: 'Next page' });
  }
  $('stud-pdf').href = `${BASE}/students/pdf?${query}`; // every matching student, not just this page
}

// ---------------- term ----------------
/** Academic year + Semester dropdowns, built from the list of terms. */
function fillTermSelects() {
  const yearSelect = $('term-year');
  const current = options.terms.find((t) => String(t.id) === termId);
  const years = [...new Set(options.terms.map((t) => t.academicYear))];
  yearSelect.replaceChildren(...years.map((y) => new Option(y.replace('-', '–'), y)));
  yearSelect.value = current ? current.academicYear : years[0];
  fillSemesters();
}
function fillSemesters() {
  const year = $('term-year').value;
  const select = $('term-semester');
  select.replaceChildren();
  for (const t of options.terms.filter((x) => x.academicYear === year)) {
    select.append(new Option(`${SEMESTER_WORD[t.semester] || t.semester}${t.isCurrent ? ' (current)' : ''}`, t.id));
  }
  if ([...select.options].some((o) => o.value === termId)) select.value = termId;
}

async function loadTerm() {
  options = await api.get(`${BASE}/options${termId ? `?termId=${termId}` : ''}`);
  termId = String(options.term.id);
  fillTermSelects();
  fillYears();
  fillDepartments();
  fillPrograms($('sec-prog'), $('sec-dept').value);
  fillPrograms($('stud-prog'), $('stud-dept').value);
  fillSections();
  studentPage = 1;
  await Promise.all([loadDepartments(), loadPrograms(), showSection(), loadStudents()]);
}

async function run(task) {
  try {
    await task();
  } catch (error) {
    await showDialog({ title: 'The report could not load.', message: error.message, confirmText: 'Close' });
  }
}

/** Dropdowns reload at once; the search box waits until typing pauses. */
function watch(form, load, { beforeLoad } = {}) {
  let typing = null;
  const go = () => { if (beforeLoad) beforeLoad(); run(load); };
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('change', (event) => { if (event.target.type !== 'search') go(); });
  form.addEventListener('input', (event) => {
    if (event.target.type !== 'search') return;
    clearTimeout(typing);
    typing = setTimeout(go, 300);
  });
  form.addEventListener('reset', () => setTimeout(go, 0)); // after the fields are cleared
}

$('term-year').addEventListener('change', () => { fillSemesters(); termId = $('term-semester').value; run(loadTerm); });
$('term-semester').addEventListener('change', () => { termId = $('term-semester').value; run(loadTerm); });

watch($('dept-filters'), loadDepartments);
watch($('prog-filters'), loadPrograms);
watch($('stud-filters'), loadStudents, {
  beforeLoad: () => {
    studentPage = 1;
    fillPrograms($('stud-prog'), $('stud-dept').value);
  },
});

// Class list: the first three dropdowns narrow the Section list; the search filters the students.
const secForm = $('sec-filters');
secForm.addEventListener('submit', (event) => event.preventDefault());
secForm.addEventListener('change', (event) => {
  if (event.target.id === 'sec-dept') fillPrograms($('sec-prog'), $('sec-dept').value);
  if (event.target.type === 'search') return;
  if (event.target.id !== 'section') fillSections();
  run(showSection);
});
let secTyping = null;
$('sec-q').addEventListener('input', () => {
  clearTimeout(secTyping);
  secTyping = setTimeout(() => run(showSection), 300);
});
secForm.addEventListener('reset', () => setTimeout(() => {
  fillPrograms($('sec-prog'), '');
  fillSections();
  run(showSection);
}, 0));

async function main() {
  await initPortal({ role: 'admin', active: 'reports' });
  await run(loadTerm);
}

main();