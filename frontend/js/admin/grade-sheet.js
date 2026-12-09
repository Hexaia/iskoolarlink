// frontend/js/admin/grade-sheet.js
// Grade sheet of one class: encode drafts, release, correct released
// grades (with a reason), and see each grade's history.
// Opened as /pages/admin/grade-sheet.html?class=<class id>.
// Revision 10: the final grade is typed directly (1.00 ... 5.00, INC, DRP),
// with shortcuts such as 12 = 1.50 (see /js/core/grade-input.js).
// Enter or ↓ moves to the next student, ↑ to the previous one.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';
import { readGrade, readFullGrade, gradeText, shortcutFor, remarkFor as remark } from '/js/core/grade-input.js';
import { parseCsv, toCsv } from '/js/core/csv-read.js';

const classId = Number(new URLSearchParams(window.location.search).get('class'));
const MANILA = { timeZone: 'Asia/Manila' };

let sheet = null;      // last response from the server
let validGrades = [];  // the grades in the school's table, e.g. [1, 1.25, ... 5]
let specialCodes = []; // ['DRP', 'INC']

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const fullName = (s) => `${s.lastName}, ${s.firstName}${s.middleName ? ` ${s.middleName.charAt(0)}.` : ''}`;
const formatDateTime = (iso) => new Date(iso).toLocaleString('en-PH', { ...MANILA, dateStyle: 'medium', timeStyle: 'short' });
const INVALID_TEXT = 'Not a valid grade';

/** What a grade box currently means: { valid, grade, special, text } (text = how it is shown). */
function readBox(input) {
  const read = readGrade(input.value, validGrades, specialCodes);
  if (read.kind === 'empty') return { valid: true, grade: null, special: '', text: '' };
  if (read.kind === 'special') return { valid: true, grade: null, special: read.code, text: read.code };
  if (read.kind === 'grade') return { valid: true, grade: read.grade, special: '', text: gradeText(read.grade) };
  return { valid: false, grade: null, special: '', text: '' };
}
const readRow = (tr) => readBox(tr.querySelector('.grade-input'));

/** Draft rows whose box differs from what is saved. */
function changedRows() {
  const out = [];
  document.querySelectorAll('#rows tr[data-editable="true"]').forEach((tr) => {
    const student = sheet.students[Number(tr.dataset.index)];
    const now = readRow(tr);
    const savedGrade = student.specialStatus ? null : student.numericalGrade;
    const savedSpecial = student.specialStatus || '';
    if (!now.valid || now.special !== savedSpecial || now.grade !== savedGrade) out.push({ tr, student, now });
  });
  return out;
}

/** Shows what the box will save ("→ 1.50"), the remark, and any problem. */
function updateRowPreview(tr) {
  const input = tr.querySelector('.grade-input');
  const now = readBox(input);
  if (now.valid) input.removeAttribute('aria-invalid');
  else input.setAttribute('aria-invalid', 'true');
  const typed = input.value.trim();
  tr.querySelector('.grade-preview').textContent = now.valid && now.text && typed.toUpperCase() !== now.text ? `→ ${now.text}` : '';
  tr.querySelector('.grade-remark').textContent = now.valid ? remark(now.grade, now.special) : INVALID_TEXT;
  tr.querySelector('.grade-remark').classList.toggle('is-invalid', !now.valid);
  updateUnsaved();
}

/** Leaving a box tidies it: "12" becomes "1.50", "i" becomes "INC". */
function tidyBox(tr) {
  const input = tr.querySelector('.grade-input');
  const now = readBox(input);
  if (now.valid) input.value = now.text;
  updateRowPreview(tr);
}

/** Enter or ↓ = next student, ↑ = previous student. */
function moveFocus(fromInput, step) {
  const boxes = [...document.querySelectorAll('#rows .grade-input:not(:disabled)')];
  const next = boxes[boxes.indexOf(fromInput) + step];
  if (next) {
    next.focus();
    next.select();
  }
}

function updateUnsaved() {
  const count = changedRows().length;
  document.getElementById('unsaved-note').textContent = count
    ? `${count} unsaved change${count === 1 ? '' : 's'}.`
    : '';
}

// ---------------- rendering ----------------
function renderSummary() {
  const { class: c, counts, releases } = sheet;
  document.title = `${c.subjectCode} ${c.sectionName} – Grade sheet`;
  document.getElementById('sheet-title').textContent = `${c.subjectCode} · ${c.subjectTitle}`;
  document.getElementById('crumb-section').textContent = c.sectionName;
  document.getElementById('stat-section').textContent = `${c.sectionName} · ${c.units}`;
  document.getElementById('stat-term').textContent = c.termLabel;
  document.getElementById('stat-students').textContent = counts.students;
  document.getElementById('stat-encoded').textContent = counts.encoded;
  document.getElementById('stat-drafts').textContent = counts.drafts ? `${counts.drafts} draft${counts.drafts === 1 ? '' : 's'}` : '';
  document.getElementById('stat-released').textContent = counts.released;
  document.getElementById('stat-last-release').textContent =
    releases.length ? `Last ${formatDateTime(releases[0].releasedAt)}` : '';
  document.getElementById('release-button').disabled = counts.drafts === 0;
}

function statusCell(student) {
  const td = el('td');
  if (student.releaseStatus === 'released') td.append(el('span', 'badge badge-approved', 'Released'));
  else if (student.releaseStatus === 'draft') td.append(el('span', 'badge badge-pending', 'Draft'));
  else td.append(el('span', 'badge badge-neutral', 'Not encoded'));
  return td;
}

function renderRows() {
  const body = document.getElementById('rows');
  body.replaceChildren();
  document.getElementById('rows-empty').hidden = sheet.students.length > 0;

  sheet.students.forEach((s, index) => {
    const released = s.releaseStatus === 'released';
    const tr = el('tr');
    tr.dataset.index = String(index);
    tr.dataset.editable = String(!released);

    const box = el('input', 'input grade-input');
    box.type = 'text';
    box.inputMode = 'decimal';
    box.autocomplete = 'off';
    box.spellcheck = false;
    box.maxLength = 4;
    box.placeholder = '—';
    box.value = s.specialStatus || gradeText(s.numericalGrade);
    box.disabled = released;
    box.setAttribute('aria-label', `Grade for ${fullName(s)}`);
    box.setAttribute('aria-describedby', 'grade-hint');

    const gradeCell = el('td', 'grade-cell');
    gradeCell.append(box, el('span', 'grade-preview'));

    const actions = el('td', 'grade-row-actions');
    if (released) {
      const correct = el('button', 'manage-link', 'Correct');
      correct.type = 'button';
      correct.addEventListener('click', () => openCorrect(s));
      actions.append(correct);
    }
    if (s.gradeId) {
      const history = el('button', 'manage-link', 'History');
      history.type = 'button';
      history.addEventListener('click', () => openHistory(s));
      actions.append(history);
    }

    tr.append(
      el('td', 'col-name grade-nowrap', s.studentNumber),
      el('td', 'col-muted', fullName(s)),
      gradeCell,
      el('td', 'grade-remark col-muted', s.remark),
      statusCell(s),
      actions
    );
    if (!released) {
      box.addEventListener('input', () => updateRowPreview(tr));
      box.addEventListener('blur', () => tidyBox(tr));
      box.addEventListener('focus', () => box.select());
      box.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === 'ArrowDown') {
          event.preventDefault(); // Enter moves on; it does not save
          moveFocus(box, 1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          moveFocus(box, -1);
        }
      });
    }
    body.append(tr);
  });
  updateUnsaved();
}

/** The "Valid grades" card: each grade, what to type, and its remark. */
function renderScale() {
  const body = document.getElementById('scale-rows');
  body.replaceChildren();
  for (const g of validGrades) {
    const tr = el('tr');
    const keys = el('td');
    keys.append(el('kbd', '', shortcutFor(g)));
    tr.append(el('td', 'grade-value', gradeText(g)), keys, el('td', 'col-muted', remark(g, '')));
    body.append(tr);
  }
  for (const sp of sheet.scale.specials) {
    const tr = el('tr');
    const keys = el('td');
    keys.append(el('kbd', '', sp.code.charAt(0).toLowerCase()));
    tr.append(el('td', 'grade-value', sp.code), keys, el('td', 'col-muted', sp.label));
    body.append(tr);
  }
  const list = document.getElementById('scale-specials');
  list.replaceChildren(...sheet.scale.specials.map((sp) => el('li', '', `${sp.code} – ${sp.label}: ${sp.description}`)));
  document.getElementById('grade-hint').textContent = 'Type the grade or its shortcut: '
    + `${validGrades.slice(0, 4).map((g) => `${shortcutFor(g)} = ${gradeText(g)}`).join(', ')} … `
    + `${sheet.scale.specials.map((sp) => `${sp.code.charAt(0).toLowerCase()} = ${sp.code}`).join(', ')}. `
    + 'Enter or ↓ goes to the next student. Clear a draft to remove it.';
}

async function load() {
  sheet = await api.get(`/api/admin/grades/classes/${classId}`);
  validGrades = [...sheet.scale.grades];
  specialCodes = sheet.scale.specials.map((sp) => sp.code);
  renderSummary();
  renderRows();
  renderScale();
}

// ---------------- save drafts ----------------
async function saveDrafts() {
  const changes = changedRows();
  const invalid = changes.filter((c) => !c.now.valid);
  if (invalid.length) {
    invalid[0].tr.querySelector('.grade-input').focus();
    await showDialog({
      title: 'Check the highlighted grades.',
      message: `Use ${validGrades.map(gradeText).join(', ')}, INC or DRP. `
        + 'Shortcuts: 1 = 1.00, 11 = 1.25, 12 = 1.50, 13 = 1.75, 2 = 2.00 … i = INC, d = DRP.',
      confirmText: 'Close',
    });
    return false;
  }
  if (!changes.length) return true;

  const button = document.getElementById('save-button');
  setBusy(button, true, 'Saving...');
  try {
    const entries = changes.map((c) => ({
      enrollmentSubjectId: c.student.enrollmentSubjectId,
      grade: c.now.grade === null ? '' : gradeText(c.now.grade),
      specialStatus: c.now.special,
    }));
    const result = await api.put(`/api/admin/grades/classes/${classId}`, { entries });
    await load();
    const parts = [];
    if (result.saved) parts.push(`${result.saved} saved`);
    if (result.removed) parts.push(`${result.removed} removed`);
    document.getElementById('unsaved-note').textContent = `Drafts ${parts.join(', ') || 'unchanged'}.`;
    return true;
  } catch (error) {
    await showDialog({ title: 'The drafts were not saved.', message: error.message, confirmText: 'Close' });
    return false;
  } finally {
    setBusy(button, false);
  }
}

document.getElementById('sheet-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveDrafts();
});

// ---------------- release ----------------
document.getElementById('release-button').addEventListener('click', async () => {
  if (changedRows().length) {
    const save = await showDialog({
      title: 'Save your changes first?',
      message: 'Some grades on the sheet are not saved yet. Only saved drafts can be released.',
      confirmText: 'Save drafts',
      cancelText: 'Cancel',
    });
    if (!save || !(await saveDrafts())) return;
  }
  const missing = sheet.students.filter((s) => !s.gradeId).length;
  if (missing) {
    await showDialog({
      title: 'Some students have no grade yet.',
      message: `${missing} student${missing === 1 ? ' has' : 's have'} no grade. Encode a grade, or INC, for everyone before releasing.`,
      confirmText: 'Close',
    });
    return;
  }
  const { counts, class: c } = sheet;
  const yes = await showDialog({
    title: `Release ${counts.drafts} grade${counts.drafts === 1 ? '' : 's'}?`,
    message: `The grades for ${c.subjectCode} (${c.sectionName}) become official and the students are notified. `
      + 'After release, a grade can only be changed with a correction and a reason.',
    confirmText: 'Release grades',
    cancelText: 'Cancel',
  });
  if (!yes) return;

  const button = document.getElementById('release-button');
  setBusy(button, true, 'Releasing...');
  try {
    const result = await api.post(`/api/admin/grades/classes/${classId}/release`);
    await load();
    await showDialog({
      title: 'Grades released.',
      message: `${result.released} grade${result.released === 1 ? ' is' : 's are'} now official and the students were notified.`,
      confirmText: 'Done',
    });
  } catch (error) {
    await showDialog({ title: 'The grades were not released.', message: error.message, confirmText: 'Close' });
    await load();
  } finally {
    setBusy(button, false);
    document.getElementById('release-button').disabled = sheet.counts.drafts === 0;
  }
});

// ---------------- correct a released grade ----------------
const correctDialog = document.getElementById('correct-dialog');
const correctForm = document.getElementById('correct-form');
let correcting = null;

function updateCorrectPreview() {
  const now = readBox(correctForm.elements.grade);
  const preview = document.getElementById('correct-preview');
  if (!correctForm.elements.grade.value.trim()) preview.textContent = 'Shortcuts work here too: 12 = 1.50, i = INC, d = DRP.';
  else if (!now.valid) preview.textContent = `${INVALID_TEXT}.`;
  else preview.textContent = `New grade: ${now.text} (${remark(now.grade, now.special)})`;
}

function openCorrect(student) {
  correcting = student;
  const f = correctForm.elements;
  correctForm.reset();
  clearFieldErrors(correctForm);
  const current = student.specialStatus || gradeText(student.numericalGrade);
  document.getElementById('correct-text').textContent =
    `${fullName(student)} · ${student.studentNumber}. Current released grade: ${current}.`;
  updateCorrectPreview();
  openStaticDialog(correctDialog);
  f.grade.focus();
}

correctForm.elements.grade.addEventListener('input', updateCorrectPreview);
correctForm.elements.grade.addEventListener('blur', () => {
  const now = readBox(correctForm.elements.grade);
  if (now.valid) correctForm.elements.grade.value = now.text;
  updateCorrectPreview();
});

correctForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(correctForm);
  const f = correctForm.elements;
  const now = readBox(f.grade);
  const body = {
    grade: now.grade === null ? '' : gradeText(now.grade),
    specialStatus: now.special,
    reason: f.reason.value.trim(),
  };
  const problems = {};
  if (!now.valid || (!now.grade && !now.special)) {
    problems.grade = `Enter a valid grade (${validGrades.map(gradeText).join(', ')}), INC or DRP.`;
  }
  if (body.reason.length < 10) problems.reason = 'Give the reason for the correction (at least 10 characters).';
  if (Object.keys(problems).length) {
    showFieldErrors(correctForm, problems).focus();
    return;
  }
  const button = document.getElementById('correct-submit');
  setBusy(button, true, 'Saving...');
  try {
    await api.post(`/api/admin/grades/${correcting.gradeId}/correct`, body);
    correctDialog.close();
    await load();
    await showDialog({
      title: 'Grade corrected.',
      message: 'The correction and its reason are saved in the grade’s history, and the student was notified.',
      confirmText: 'Done',
    });
  } catch (error) {
    const first = error.details && showFieldErrors(correctForm, error.details);
    if (first) first.focus();
    else await showDialog({ title: 'The correction was not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- CSV template and import (10D) ----------------
// The file is read here in the browser. Its grades only fill the sheet's
// boxes; nothing is saved until "Save drafts" is pressed, so the usual
// checks apply. Full grades only (1.25, 1.5, INC), no shortcuts.
const importDialog = document.getElementById('import-dialog');
const importForm = document.getElementById('import-form');
const NUMBER_HEADINGS = ['student_number', 'student_no', 'student_id', 'student number', 'student id', 'id number'];
const GRADE_HEADINGS = ['grade', 'final_grade', 'final grade'];
let importReady = []; // [{ index, text }] rows that can go into the sheet

document.getElementById('template-button').addEventListener('click', () => {
  const rows = [['student_number', 'name', 'grade']];
  for (const s of sheet.students) {
    if (s.releaseStatus === 'released') continue; // released grades change only through "Correct"
    rows.push([s.studentNumber, fullName(s), s.specialStatus || gradeText(s.numericalGrade)]);
  }
  const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const link = el('a');
  link.href = URL.createObjectURL(blob);
  link.download = `grades-${sheet.class.subjectCode}-${sheet.class.sectionName}.csv`.replace(/[^\w.-]+/g, '-');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

function showImportStep(step) {
  importForm.hidden = step !== 1;
  document.getElementById('import-preview').hidden = step !== 2;
}

document.getElementById('import-button').addEventListener('click', () => {
  importForm.reset();
  clearFieldErrors(importForm);
  showImportStep(1);
  openStaticDialog(importDialog);
});
document.getElementById('import-back').addEventListener('click', () => {
  importForm.reset();
  showImportStep(1);
});

/** Checks every row of the file against this class. */
function checkFileRows(table) {
  const heads = table[0].map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());
  const numberCol = heads.findIndex((h) => NUMBER_HEADINGS.includes(h) || NUMBER_HEADINGS.includes(h.replace(/ /g, '_')));
  const gradeCol = heads.findIndex((h) => GRADE_HEADINGS.includes(h) || GRADE_HEADINGS.includes(h.replace(/ /g, '_')));
  if (numberCol < 0 || gradeCol < 0) {
    return { error: `The file needs a "student_number" column and a "grade" column. Found: ${table[0].join(', ') || 'nothing'}. Use Download template to get the right headings.` };
  }
  const byNumber = new Map(sheet.students.map((s, index) => [s.studentNumber, { s, index }]));
  const seen = new Set();
  const results = [];
  table.slice(1).forEach((cells, i) => {
    const line = i + 2; // row 1 is the headings
    const number = (cells[numberCol] || '').trim();
    const typed = (cells[gradeCol] || '').trim();
    const found = byNumber.get(number);
    const who = found ? `${number} · ${fullName(found.s)}` : number || '(no student number)';
    const read = readFullGrade(typed, validGrades, specialCodes);
    let kind = 'ready';
    let message = '';
    let text = '';
    if (!number) { kind = 'problem'; message = 'No student number.'; }
    else if (!found) { kind = 'problem'; message = 'This student is not in this class.'; }
    else if (seen.has(number)) { kind = 'problem'; message = 'Listed twice in the file.'; }
    else if (read.kind === 'empty') { kind = 'skipped'; message = 'No grade: skipped.'; }
    else if (read.kind === 'invalid') {
      kind = 'problem';
      message = `“${typed}” is not a valid grade. Use ${validGrades.map(gradeText).join(', ')}, INC or DRP.`;
    } else if (found.s.releaseStatus === 'released') { kind = 'skipped'; message = 'Already released: use Correct instead.'; }
    else {
      text = read.kind === 'special' ? read.code : gradeText(read.grade);
      message = `→ ${text} (${remark(read.grade ?? null, read.kind === 'special' ? read.code : '')})`;
    }
    if (number) seen.add(number);
    results.push({ line, who, typed, kind, message, index: found ? found.index : null, text });
  });
  return { results };
}

importForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(importForm);
  const file = importForm.elements.file.files[0];
  if (!file) {
    showFieldErrors(importForm, { file: 'Choose the CSV file first.' }).focus();
    return;
  }
  if (file.size > 1024 * 1024) {
    showFieldErrors(importForm, { file: 'This file is too big for a grade sheet (1 MB at most).' }).focus();
    return;
  }
  let table;
  try {
    table = parseCsv(await file.text());
  } catch {
    showFieldErrors(importForm, { file: 'The file could not be read. Save it as CSV UTF-8 and try again.' }).focus();
    return;
  }
  if (table.length < 2) {
    showFieldErrors(importForm, { file: 'The file has no rows under the headings.' }).focus();
    return;
  }
  const { error, results } = checkFileRows(table);
  if (error) {
    showFieldErrors(importForm, { file: error }).focus();
    return;
  }

  importReady = results.filter((r) => r.kind === 'ready').map((r) => ({ index: r.index, text: r.text }));
  const count = (kind) => results.filter((r) => r.kind === kind).length;
  document.getElementById('import-file-name').textContent = `${file.name} · ${results.length} row${results.length === 1 ? '' : 's'}`;
  const totals = document.getElementById('import-totals');
  totals.replaceChildren(
    el('li', 'is-ready', `${count('ready')} ready`),
    el('li', 'is-skipped', `${count('skipped')} skipped`),
    el('li', 'is-problem', `${count('problem')} with problems`)
  );
  const body = document.getElementById('import-rows');
  body.replaceChildren();
  // Problems first, so they are seen.
  const order = { problem: 0, skipped: 1, ready: 2 };
  for (const r of [...results].sort((a, b) => order[a.kind] - order[b.kind] || a.line - b.line)) {
    const tr = el('tr');
    const result = el('td', 'import-result', r.message);
    result.dataset.kind = r.kind;
    tr.append(el('td', 'col-muted', String(r.line)), el('td', '', r.who), el('td', '', r.typed || '—'), result);
    body.append(tr);
  }
  const apply = document.getElementById('import-apply');
  apply.disabled = importReady.length === 0;
  apply.textContent = importReady.length
    ? `Put ${importReady.length} grade${importReady.length === 1 ? '' : 's'} into the sheet`
    : 'Nothing to put into the sheet';
  showImportStep(2);
});

document.getElementById('import-apply').addEventListener('click', () => {
  for (const { index, text } of importReady) {
    const tr = document.querySelector(`#rows tr[data-index="${index}"]`);
    if (!tr || tr.dataset.editable !== 'true') continue;
    tr.querySelector('.grade-input').value = text;
    tr.classList.add('grade-imported');
    updateRowPreview(tr);
  }
  importDialog.close();
  const note = document.getElementById('unsaved-note');
  note.textContent = `${importReady.length} grade${importReady.length === 1 ? '' : 's'} from the file are in the sheet (highlighted). `
    + 'Check them, then press Save drafts.';
});

// ---------------- history ----------------
const ACTION = { encoded: 'Encoded', updated: 'Changed (draft)', released: 'Released', corrected: 'Corrected' };
// Grades from before revision 10 also show the percentage they came from.
const describe = (pct, grade, special) => {
  if (special) return special;
  if (grade === null || grade === undefined) return '—';
  return pct === null || pct === undefined ? gradeText(grade) : `${gradeText(grade)} (from ${Number(pct)}%)`;
};

async function openHistory(student) {
  const dialog = document.getElementById('history-dialog');
  document.getElementById('history-who').textContent = `${fullName(student)} · ${student.studentNumber}`;
  const list = document.getElementById('history-list');
  list.replaceChildren(el('li', 'dash-muted', 'Loading…'));
  if (!dialog.open) openStaticDialog(dialog);
  try {
    const { history } = await api.get(`/api/admin/grades/${student.gradeId}/history`);
    list.replaceChildren();
    for (const h of history) {
      const item = el('li');
      item.append(el('p', 'grade-history-title', `${ACTION[h.action] || h.action} · ${formatDateTime(h.changedAt)}`));
      let line = `By ${h.changedByName}`;
      if (h.action === 'encoded') line += ` · ${describe(h.newPercentage, h.newGrade, h.newSpecial)}`;
      if (h.action === 'updated' || h.action === 'corrected') {
        line += ` · ${describe(h.oldPercentage, h.oldGrade, h.oldSpecial)} → ${describe(h.newPercentage, h.newGrade, h.newSpecial)}`;
      }
      item.append(el('p', 'dash-muted', line));
      if (h.reason) item.append(el('p', 'grade-history-reason', `Reason: ${h.reason}`));
      list.append(item);
    }
  } catch (error) {
    list.replaceChildren(el('li', 'field-error', error.message));
  }
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'grades' });
  if (!Number.isInteger(classId) || classId < 1) {
    document.getElementById('sheet-title').textContent = 'Class not found';
    return;
  }
  try {
    await load();
  } catch (error) {
    document.getElementById('sheet-title').textContent = 'Class not found';
    await showDialog({ title: 'The grade sheet could not load.', message: error.message, confirmText: 'Close' });
  }
  // Warn before leaving with unsaved grades.
  window.addEventListener('beforeunload', (event) => {
    if (sheet && changedRows().length) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

main();