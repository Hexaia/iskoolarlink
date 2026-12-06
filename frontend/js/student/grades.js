// frontend/js/student/grades.js
// My grades (S08): GWA, units earned, grade status and the released course
// grades of one term. The two term buttons open the "Academic term"
// dialog (GRADETERM) to switch terms.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';

const STATUS = {
  none: 'No term yet',
  not_released: 'Not yet released',
  partly_released: 'Partly released',
  released: 'Released',
};
const YEAR = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };

let data = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);
const splitTerm = (label) => label.replace('AY ', '').split(' · '); // ["2026–2027", "First semester"]

function render() {
  const { term, courses, pending, enrollment } = data;
  const [year, semester] = term ? splitTerm(term.label) : ['No term', '—'];
  $('pick-year').textContent = term ? `AY ${year}` : year;
  $('pick-semester').textContent = semester;
  $('courses-term').textContent = term ? `${semester} · AY ${year}` : '';

  // Figures
  $('gwa').textContent = data.gwa === null ? '—' : data.gwa.toFixed(data.gwaDecimals);
  $('gwa-note').textContent = data.gwa === null
    ? 'Available after grades are released'
    : 'From released grades; INC, DRP and 4.00 are not averaged';
  $('units').textContent = String(data.unitsEarned);
  $('units-note').textContent = courses.length ? 'From passed courses that are released' : 'No completed courses posted';
  $('grade-status').textContent = STATUS[data.status];

  // Course rows (released grades only)
  const body = $('courses');
  body.replaceChildren();
  for (const c of courses) {
    const remark = el('td', 'course-remark', c.remark);
    remark.dataset.remark = c.remark;
    const tr = el('tr');
    tr.append(el('td', '', c.code), el('td', '', c.title), el('td', '', String(c.units)),
      el('td', 'course-grade', c.finalGrade), remark);
    body.append(tr);
  }
  const pendingNote = $('courses-pending');
  pendingNote.hidden = !(courses.length && pending);
  pendingNote.textContent = `${pending} more subject${pending === 1 ? ' is' : 's are'} waiting for the registrar to release grades.`;

  $('grades-empty').hidden = courses.length > 0;
  $('empty-ref').textContent = enrollment
    ? `Enrollment reference: ${enrollment.referenceNo} · ${enrollment.departmentCode} · ${YEAR[enrollment.yearLevel] || ''}`
    : 'You are not enrolled in this term.';

  const r = data.registrar;
  $('progress-text').textContent = 'Grades and earned units are updated after official release. '
    + `If a grade is missing or needs correction, contact the ${r.office}.`;
  $('registrar-contact').textContent = [r.email, r.hours].filter(Boolean).join(' · ');
}

async function load(termId) {
  data = await api.get(`/api/student/grades${termId ? `?termId=${termId}` : ''}`);
  render();
}

// ---------------- Academic term dialog ----------------
const termDialog = $('term-dialog');
let chosenTermId = null;

function openTerms() {
  const options = $('term-options');
  options.replaceChildren();
  chosenTermId = data.term ? data.term.id : null;
  for (const t of data.terms) {
    const button = el('button', 'term-option', t.label);
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(t.id === chosenTermId));
    if (t.isCurrent) button.append(el('small', '', 'Current'));
    button.addEventListener('click', () => {
      chosenTermId = t.id;
      options.querySelectorAll('.term-option').forEach((b) => b.setAttribute('aria-checked', String(b === button)));
    });
    options.append(button);
  }
  $('term-only').hidden = data.terms.length > 1;
  openStaticDialog(termDialog);
}

$('pick-year').addEventListener('click', openTerms);
$('pick-semester').addEventListener('click', openTerms);
$('term-done').addEventListener('click', async () => {
  termDialog.close();
  if (chosenTermId && (!data.term || chosenTermId !== data.term.id)) {
    try {
      await load(chosenTermId);
    } catch (error) {
      await showDialog({ title: 'Grades could not load.', message: error.message, confirmText: 'Close' });
    }
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'student', active: 'grades' });
  try {
    await load();
  } catch (error) {
    await showDialog({ title: 'Your grades could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();