// frontend/js/admin/grade-sheet.js
// Grade sheet of one class: encode drafts, release, correct released
// grades (with a reason), and see each grade's history.
// Opened as /pages/admin/grade-sheet.html?class=<class id>.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const classId = Number(new URLSearchParams(window.location.search).get('class'));
const MANILA = { timeZone: 'Asia/Manila' };
const PERCENT = /^\d{1,3}(\.\d{1,2})?$/; // same rule as the server

let sheet = null;      // last response from the server
let ranges = [];       // CvSU bands, highest first

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const fullName = (s) => `${s.lastName}, ${s.firstName}${s.middleName ? ` ${s.middleName.charAt(0)}.` : ''}`;
const formatDateTime = (iso) => new Date(iso).toLocaleString('en-PH', { ...MANILA, dateStyle: 'medium', timeStyle: 'short' });
const gradeText = (n) => (n === null || n === undefined ? '' : Number(n).toFixed(2));

/** The same rules as the server, used only for the live preview. */
function transmute(percentage) {
  const band = ranges.find((r) => percentage >= r.minPercentage);
  return band ? band.grade : null;
}
function remark(grade, special) {
  if (special === 'INC') return 'Incomplete';
  if (special === 'DRP') return 'Dropped';
  if (grade === null) return '';
  if (grade <= 3) return 'Passed';
  if (grade === 4) return 'Incomplete';
  return 'Failed';
}
/** What a row's inputs currently mean: { valid, percentage, special, grade }. */
function readRow(tr) {
  const pctInput = tr.querySelector('.grade-pct');
  const special = tr.querySelector('.grade-special').value;
  const raw = pctInput.value.trim();
  if (special) return { valid: true, percentage: '', special, grade: null };
  if (raw === '') return { valid: true, percentage: '', special: '', grade: null };
  const ok = PERCENT.test(raw) && Number(raw) <= 100;
  return { valid: ok, percentage: raw, special: '', grade: ok ? transmute(Number(raw)) : null };
}
/** Draft rows whose inputs differ from what is saved. */
function changedRows() {
  const out = [];
  document.querySelectorAll('#rows tr[data-editable="true"]').forEach((tr) => {
    const student = sheet.students[Number(tr.dataset.index)];
    const now = readRow(tr);
    const savedPct = student.percentage === null ? '' : String(student.percentage);
    const savedSpecial = student.specialStatus || '';
    const samePct = now.special ? true : (now.percentage === '' ? savedPct === '' : Number(now.percentage) === Number(savedPct || NaN));
    if (now.special !== savedSpecial || !samePct) out.push({ tr, student, now });
  });
  return out;
}

function updateRowPreview(tr) {
  const now = readRow(tr);
  const pctInput = tr.querySelector('.grade-pct');
  pctInput.disabled = Boolean(now.special);
  if (now.valid) pctInput.removeAttribute('aria-invalid');
  else pctInput.setAttribute('aria-invalid', 'true');
  tr.querySelector('.grade-value').textContent = now.special ? now.special : gradeText(now.grade);
  tr.querySelector('.grade-remark').textContent = now.valid ? remark(now.grade, now.special) : 'Check the percentage';
  updateUnsaved();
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

    const pct = el('input', 'input grade-pct');
    pct.type = 'text';
    pct.inputMode = 'decimal';
    pct.maxLength = 6;
    pct.placeholder = '0–100';
    pct.value = s.percentage === null ? '' : String(s.percentage);
    pct.disabled = released || Boolean(s.specialStatus);
    pct.setAttribute('aria-label', `Percentage for ${fullName(s)}`);

    const special = el('select', 'input grade-special');
    special.append(new Option('—', ''));
    sheet.scale.specials.forEach((sp) => special.append(new Option(sp.code, sp.code)));
    special.value = s.specialStatus || '';
    special.disabled = released;
    special.setAttribute('aria-label', `Special status for ${fullName(s)}`);

    const pctCell = el('td');
    pctCell.append(pct);
    const specialCell = el('td');
    specialCell.append(special);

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
      pctCell,
      specialCell,
      el('td', 'grade-value', s.specialStatus || gradeText(s.numericalGrade)),
      el('td', 'grade-remark col-muted', s.remark),
      statusCell(s),
      actions
    );
    if (!released) {
      pct.addEventListener('input', () => updateRowPreview(tr));
      special.addEventListener('change', () => updateRowPreview(tr));
    }
    body.append(tr);
  });
  updateUnsaved();
}

function renderScale() {
  const body = document.getElementById('scale-rows');
  body.replaceChildren();
  for (const r of ranges) {
    const tr = el('tr');
    tr.append(
      el('td', '', `${r.minPercentage.toFixed(2)} – ${r.maxPercentage.toFixed(2)}`),
      el('td', '', r.grade.toFixed(2))
    );
    body.append(tr);
  }
  const list = document.getElementById('scale-specials');
  list.replaceChildren(...sheet.scale.specials.map((sp) => el('li', '', `${sp.code} – ${sp.label}: ${sp.description}`)));
  document.getElementById('scale-title').textContent = sheet.scale.name;
}

async function load() {
  sheet = await api.get(`/api/admin/grades/classes/${classId}`);
  ranges = [...sheet.scale.ranges].sort((a, b) => b.minPercentage - a.minPercentage);
  renderSummary();
  renderRows();
  renderScale();
}

// ---------------- save drafts ----------------
async function saveDrafts() {
  const changes = changedRows();
  const invalid = changes.filter((c) => !c.now.valid);
  if (invalid.length) {
    invalid[0].tr.querySelector('.grade-pct').focus();
    await showDialog({
      title: 'Check the highlighted percentages.',
      message: 'Enter 0 to 100, with up to two decimals (for example 87.5 or 96.65).',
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
      percentage: c.now.percentage,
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
  const f = correctForm.elements;
  f.percentage.disabled = Boolean(f.specialStatus.value);
  const raw = f.percentage.value.trim();
  const preview = document.getElementById('correct-preview');
  if (f.specialStatus.value) preview.textContent = `New grade: ${f.specialStatus.value}`;
  else if (raw && PERCENT.test(raw) && Number(raw) <= 100) {
    const g = transmute(Number(raw));
    preview.textContent = `New grade: ${gradeText(g)} (${remark(g, '')})`;
  } else preview.textContent = '';
}

function openCorrect(student) {
  correcting = student;
  const f = correctForm.elements;
  correctForm.reset();
  clearFieldErrors(correctForm);
  if (f.specialStatus.options.length === 1) {
    sheet.scale.specials.forEach((sp) => f.specialStatus.append(new Option(`${sp.code} – ${sp.label}`, sp.code)));
  }
  const current = student.specialStatus
    ? student.specialStatus
    : `${student.percentage}% (${gradeText(student.numericalGrade)})`;
  document.getElementById('correct-text').textContent =
    `${fullName(student)} · ${student.studentNumber}. Current released grade: ${current}.`;
  updateCorrectPreview();
  openStaticDialog(correctDialog);
  f.percentage.focus();
}

correctForm.elements.percentage.addEventListener('input', updateCorrectPreview);
correctForm.elements.specialStatus.addEventListener('change', updateCorrectPreview);

correctForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(correctForm);
  const f = correctForm.elements;
  const body = {
    percentage: f.specialStatus.value ? '' : f.percentage.value.trim(),
    specialStatus: f.specialStatus.value,
    reason: f.reason.value.trim(),
  };
  const problems = {};
  if (!body.specialStatus && !(PERCENT.test(body.percentage) && Number(body.percentage) <= 100)) {
    problems.percentage = 'Enter 0 to 100, with up to two decimals.';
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

// ---------------- history ----------------
const ACTION = { encoded: 'Encoded', updated: 'Changed (draft)', released: 'Released', corrected: 'Corrected' };
const describe = (pct, grade, special) => {
  if (special) return special;
  if (pct === null || pct === undefined) return '—';
  return `${Number(pct)}% (${gradeText(grade)})`;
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
  await initPortal({ role: 'admin', active: 'sections' });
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