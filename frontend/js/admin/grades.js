// frontend/js/admin/grades.js
// Grades tab: every class of a term with its grading progress.
// "Open sheet →" goes to the grade sheet of that class.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const STATUS = {
  not_started: ['Not started', 'badge-neutral'],
  draft: ['Draft', 'badge-pending'],
  partly_released: ['Partly released', 'badge-review'],
  released: ['Released', 'badge-approved'],
};

let classes = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function render() {
  const form = document.getElementById('filters');
  const search = form.elements.search.value.trim().toLowerCase();
  const status = form.elements.status.value;
  const shown = classes.filter((c) =>
    (!status || c.status === status)
    && (!search || `${c.sectionName} ${c.subjectCode} ${c.subjectTitle}`.toLowerCase().includes(search)));

  const body = document.getElementById('classes');
  body.replaceChildren();
  for (const c of shown) {
    const [label, cls] = STATUS[c.status];
    const badge = el('td');
    badge.append(el('span', `badge ${cls}`, label));
    const link = el('a', 'manage-link', 'Open sheet →');
    link.href = `/pages/admin/grade-sheet.html?class=${c.id}`;
    link.setAttribute('aria-label', `Open the grade sheet of ${c.subjectCode}, ${c.sectionName}`);
    const action = el('td');
    action.append(link);

    const subject = el('td', 'col-muted');
    subject.append(el('strong', 'grade-code', c.subjectCode), document.createTextNode(` ${c.subjectTitle}`));

    const tr = el('tr');
    tr.append(
      el('td', 'col-name', c.sectionName),
      subject,
      el('td', 'col-muted', String(c.units)),
      el('td', 'col-muted', String(c.students)),
      el('td', 'col-muted', c.students ? `${c.encoded} of ${c.students}` : '—'),
      badge,
      action
    );
    body.append(tr);
  }

  const empty = document.getElementById('classes-empty');
  empty.hidden = shown.length > 0;
  empty.textContent = classes.length === 0
    ? 'No classes in this term yet. Add subjects to sections under Sections → Manage schedule.'
    : 'No classes match your search.';
}

async function load(termId) {
  try {
    const data = await api.get(`/api/admin/grades/classes${termId ? `?termId=${termId}` : ''}`);
    classes = data.classes;
    const select = document.getElementById('filter-term');
    if (!select.options.length) {
      data.terms.forEach((t) => select.append(new Option(t.label.replace('AY ', ''), t.id)));
      if (data.term) select.value = data.term.id;
    }
    render();
  } catch (error) {
    await showDialog({ title: 'Classes could not load.', message: error.message, confirmText: 'Close' });
  }
}

async function main() {
  await initPortal({ role: 'admin', active: 'sections' });
  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  form.elements.search.addEventListener('input', render);
  form.elements.status.addEventListener('change', render);
  form.elements.termId.addEventListener('change', (event) => load(event.target.value));
  await load();
}

main();