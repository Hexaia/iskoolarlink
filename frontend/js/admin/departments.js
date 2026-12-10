// frontend/js/admin/departments.js
// Departments and programs (A04):
//   - one card per department: code, name, enrolled students, programs
//   - "Manage →" (read aloud as "Manage DIT") opens a dialog to rename the department, rename its
//     programs, open/close them for enrollment, and add new programs
// The server checks every change again and saves all of it or nothing.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const word = (n) => WORDS[n] || String(n);
const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const twoDigits = (n) => String(n).padStart(2, '0');

let departments = [];
let editing = null;   // the department open in the dialog
let before = null;    // what the form showed when it opened (for "Save these changes?")
let newCount = 0;     // numbering for "new program" rows

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

// ---------------- cards ----------------
function renderPage(data) {
  departments = data.departments;
  const { totals } = data;
  document.getElementById('total-departments').textContent = twoDigits(totals.departments);
  document.getElementById('total-programs').textContent = twoDigits(totals.programs);
  document.getElementById('total-enrolled').textContent = formatNumber(totals.enrolled);
  document.getElementById('dept-subtitle').textContent =
    `${word(totals.departments)} departments. ${word(totals.programs)} pathways. One connected academic community.`;

  const grid = document.getElementById('departments');
  grid.replaceChildren();
  for (const dept of departments) {
    const card = el('section', 'card dept-card');
    card.setAttribute('aria-labelledby', `dept-${dept.id}-name`);

    const head = el('div', 'dept-card-head');
    const info = el('div');
    const name = el('h2', 'dept-name', dept.name);
    name.id = `dept-${dept.id}-name`;
    const open = dept.programs.filter((p) => p.isActive).length;
    info.append(name, el('p', 'dept-meta',
      `${formatNumber(dept.enrolled)} enrolled student${dept.enrolled === 1 ? '' : 's'} · ${open} program${open === 1 ? '' : 's'}`));
    head.append(el('span', 'dept-code', dept.code), info);

    const list = el('ul', 'dept-list');
    for (const program of dept.programs) {
      const li = el('li', program.isActive ? '' : 'is-closed', program.name);
      if (!program.isActive) li.append(el('span', 'dept-closed-tag', '(closed to enrollment)'));
      list.append(li);
    }
    if (!dept.programs.length) list.append(el('li', 'is-closed', 'No programs yet'));

    const manage = el('button', 'btn btn-secondary', 'Manage →'); // the card already shows the code
    manage.type = 'button';
    manage.setAttribute('aria-label', `Manage ${dept.code}`);
    manage.addEventListener('click', () => openManage(dept));

    card.append(head, list, manage);
    grid.append(card);
  }
}

async function loadDepartments() {
  try {
    renderPage(await api.get('/api/admin/departments'));
  } catch (error) {
    await showDialog({ title: 'Departments could not load.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- manage dialog ----------------
const dialog = document.getElementById('dept-dialog');
const form = document.getElementById('dept-form');

/** A text field with its label and red error line. */
function textField({ id, name, label, value = '', maxLength = 150, placeholder = '' }) {
  const field = el('div', 'field');
  const lab = el('label', 'label', label);
  lab.htmlFor = id;
  const input = el('input', 'input');
  input.id = id;
  input.name = name;
  input.value = value;
  input.maxLength = maxLength;
  input.autocomplete = 'off';
  if (placeholder) input.placeholder = placeholder;
  input.setAttribute('aria-describedby', `${name}-error`);
  const error = el('p', 'field-error');
  error.id = `${name}-error`;
  field.append(lab, input, error);
  return field;
}

function programRow(program) {
  const row = el('div', 'dept-program');
  row.dataset.programId = program.id;
  row.append(textField({
    id: `program-${program.id}-input`, name: `program-${program.id}`,
    label: `Program (${program.code})`, value: program.name,
  }));

  const foot = el('div', 'dept-program-foot');
  const toggle = el('label', 'checkbox');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = program.isActive;
  box.dataset.role = 'active';
  box.name = `program-${program.id}-active`;
  box.dataset.confirmLabel = `${program.code} open for enrollment`;
  toggle.append(box, document.createTextNode('Open for enrollment'));
  foot.append(toggle, el('span', '', `${formatNumber(program.enrolled)} enrolled this term`));
  row.append(foot);
  return row;
}

function addNewRow() {
  const index = newCount;
  newCount += 1;
  const row = el('div', 'dept-program');
  row.dataset.newIndex = index;
  const fields = el('div', 'dept-program-row');
  fields.append(
    textField({ id: `new-${index}-code-input`, name: `new-${index}-code`, label: 'Code', maxLength: 20, placeholder: 'e.g. BSIS' }),
    textField({ id: `new-${index}-name-input`, name: `new-${index}-name`, label: 'New program name', placeholder: 'Bachelor of Science in …' })
  );
  fields.querySelector('input[name$="-code"]').dataset.confirmLabel = 'New program code';
  const foot = el('div', 'dept-program-foot');
  const remove = el('button', 'btn-link', 'Remove');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    row.remove();
    updateProgramsLabel();
  });
  foot.append(el('span', '', 'Opens for enrollment once saved.'), remove);
  row.append(fields, foot);
  document.getElementById('dept-new-list').append(row);
  updateProgramsLabel();
  row.querySelector('input').focus();
}

function updateProgramsLabel() {
  const open = form.querySelectorAll('[data-role="active"]:checked').length
    + document.getElementById('dept-new-list').children.length;
  document.getElementById('dept-programs-label').textContent = `Available programs · ${open}`;
}

function openManage(dept) {
  editing = dept;
  newCount = 0;
  form.reset();
  clearFieldErrors(form);
  document.getElementById('dept-dialog-title').textContent = `Manage ${dept.code}`;
  form.elements.name.value = dept.name;

  const list = document.getElementById('dept-program-list');
  list.replaceChildren(...dept.programs.map(programRow));
  document.getElementById('dept-new-list').replaceChildren();
  updateProgramsLabel();
  openStaticDialog(dialog);
  before = snapshotForm(form);
  form.elements.name.focus();
}

/** Turns server error keys into the names of this form's fields. */
function mapErrors(details, programs) {
  const mapped = {};
  for (const [key, message] of Object.entries(details || {})) {
    // From the validator: "programs[2].name", "newPrograms[0].code"
    let match = key.match(/^programs\[(\d+)\]/);
    if (match && programs[Number(match[1])]) {
      mapped[`program-${programs[Number(match[1])].id}`] = message;
      continue;
    }
    match = key.match(/^newPrograms\[(\d+)\]\.(code|name)/);
    if (match) {
      const row = document.getElementById('dept-new-list').children[Number(match[1])];
      if (row) mapped[`new-${row.dataset.newIndex}-${match[2]}`] = message;
      continue;
    }
    // From the service: "program-3", "new-0-code" (by position in the list)
    match = key.match(/^new-(\d+)-(code|name)$/);
    if (match) {
      const row = document.getElementById('dept-new-list').children[Number(match[1])];
      if (row) mapped[`new-${row.dataset.newIndex}-${match[2]}`] = message;
      continue;
    }
    mapped[key] = message;
  }
  return mapped;
}

async function saveDepartment(event) {
  event.preventDefault();
  clearFieldErrors(form);

  const programs = [...document.querySelectorAll('#dept-program-list .dept-program')].map((row) => ({
    id: Number(row.dataset.programId),
    name: row.querySelector('input.input').value.trim(),
    isActive: row.querySelector('[data-role="active"]').checked,
  }));
  const newPrograms = [...document.querySelectorAll('#dept-new-list .dept-program')].map((row) => {
    const [code, name] = row.querySelectorAll('input.input');
    return { code: code.value.trim(), name: name.value.trim() };
  });

  // Quick checks in the browser (the server checks everything again).
  const missing = {};
  if (form.elements.name.value.trim().length < 3) missing.name = 'Department name must be at least 3 characters.';
  programs.forEach((p) => { if (p.name.length < 3) missing[`program-${p.id}`] = 'Program name must be at least 3 characters.'; });
  document.querySelectorAll('#dept-new-list .dept-program').forEach((row, i) => {
    const index = row.dataset.newIndex;
    if (!/^[A-Za-z0-9]{2,20}$/.test(newPrograms[i].code)) missing[`new-${index}-code`] = 'Use 2 to 20 letters or numbers.';
    if (newPrograms[i].name.length < 3) missing[`new-${index}-name`] = 'Program name must be at least 3 characters.';
  });
  if (Object.keys(missing).length) {
    showFieldErrors(form, missing).focus();
    return;
  }

  if (!(await confirmChanges(form, before, { subject: `${editing.code} · ${editing.name}` }))) return;
  const button = document.getElementById('dept-save');
  setBusy(button, true, 'Saving...');
  try {
    const result = await api.patch(`/api/admin/departments/${editing.id}`, {
      name: form.elements.name.value.trim(),
      programs,
      newPrograms,
    });
    dialog.close();
    await loadDepartments();
    await showDialog({
      title: result.changed ? `${editing.code} saved.` : 'Nothing to save.',
      message: result.changed ? `Changes: ${result.changes.join('; ')}.` : 'No details were changed.',
      confirmText: 'Done',
    });
  } catch (error) {
    const mapped = mapErrors(error.details, programs);
    const first = Object.keys(mapped).length ? showFieldErrors(form, mapped) : null;
    if (first) first.focus();
    else await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'departments' });
  document.getElementById('dept-add').addEventListener('click', addNewRow);
  form.addEventListener('change', (event) => {
    if (event.target.dataset.role === 'active') updateProgramsLabel();
  });
  form.addEventListener('submit', saveDepartment);
  await loadDepartments();
}

main();