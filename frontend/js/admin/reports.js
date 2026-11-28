// frontend/js/admin/reports.js
// Reports page: pick a term, preview each report, download it as a PDF.
// The PDFs are built on the server (GET .../pdf); the download links are
// plain links, so the browser saves the file with its own name.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const $ = (id) => document.getElementById(id);
const BASE = '/api/admin/reports';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
const num = (value) => el('td', 'num', value);
const th = (text, className) => { const c = el('th', className, text); c.scope = 'col'; return c; };
const emptyRow = (cols, text) => { const td = el('td', 'col-muted', text); td.colSpan = cols; const tr = el('tr'); tr.append(td); return tr; };

let termId = '';

// ---------------- 1. per department ----------------
async function loadDepartments() {
  const r = await api.get(`${BASE}/departments?termId=${termId}`);
  const body = $('dept-rows');
  body.replaceChildren();
  for (const d of r.departments) {
    const name = el('td', 'col-name');
    name.append(el('span', 'code', d.code), document.createTextNode(d.name));
    const tr = el('tr');
    tr.append(num(d.rank), name, num(d.enrolled), num(d.awaitingSection), num(d.total), num(`${d.share.toFixed(1)}%`));
    body.append(tr);
  }
  if (!r.departments.length) body.append(emptyRow(6, 'No departments yet.'));
  const foot = $('dept-total');
  const tr = el('tr');
  tr.append(el('td'), el('td', '', 'Total'), num(r.totals.enrolled), num(r.totals.awaitingSection), num(r.totals.total),
    num(r.totals.total ? '100.0%' : '0.0%'));
  foot.replaceChildren(tr);
  $('dept-pdf').href = `${BASE}/departments/pdf?termId=${termId}`;
}

// ---------------- 2. per program ----------------
async function loadPrograms() {
  const r = await api.get(`${BASE}/programs?termId=${termId}`);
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
  if (!r.departments.length) body.append(emptyRow(r.years.length + 2, 'No programs yet.'));
  const tr = el('tr');
  tr.append(el('td', '', 'Total'), ...r.years.map((y) => num(r.totals.byYear[y])), num(r.totals.total));
  $('prog-total').replaceChildren(tr);
  $('prog-pdf').href = `${BASE}/programs/pdf?termId=${termId}`;
}

// ---------------- 3. class list ----------------
function fillSections(sections) {
  const select = $('section');
  select.replaceChildren();
  if (!sections.length) {
    select.append(new Option('No sections in this term', ''));
    select.disabled = true;
  } else {
    select.disabled = false;
    select.append(new Option('Choose a section', ''));
    for (const s of sections) {
      select.append(new Option(`${s.programCode} ${s.name} · Year ${s.yearLevel} · ${s.students} student${s.students === 1 ? '' : 's'}`, s.id));
    }
  }
  showSection();
}

async function showSection() {
  const id = $('section').value;
  $('sec-pdf').hidden = !id;
  $('sec-wrap').hidden = true;
  $('sec-empty').hidden = true;
  if (!id) return;
  const r = await api.get(`${BASE}/sections/${id}`);
  const s = r.section;
  $('sec-sub').textContent = `${s.programName} · ${s.yearWord} · ${r.students.length} of ${s.capacity} seats`;
  $('sec-pdf').href = `${BASE}/sections/${id}/pdf`;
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
  $('sec-empty').textContent = 'No students are assigned to this section yet. The PDF will show an empty list.';
}

// ---------------- term ----------------
async function loadTerm() {
  const options = await api.get(`${BASE}/options${termId ? `?termId=${termId}` : ''}`);
  termId = String(options.term.id);
  const select = $('term');
  if (!select.options.length) {
    for (const t of options.terms) select.append(new Option(t.isCurrent ? `${t.label} (current)` : t.label, t.id));
  }
  select.value = termId;
  fillSections(options.sections);
  await Promise.all([loadDepartments(), loadPrograms()]);
}

async function run(task) {
  try {
    await task();
  } catch (error) {
    await showDialog({ title: 'The report could not load.', message: error.message, confirmText: 'Close' });
  }
}

$('term').addEventListener('change', (e) => { termId = e.target.value; run(loadTerm); });
$('section').addEventListener('change', () => run(showSection));

async function main() {
  await initPortal({ role: 'admin', active: 'reports' });
  await run(loadTerm);
}

main();