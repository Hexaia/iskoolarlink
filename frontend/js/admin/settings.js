// frontend/js/admin/settings.js
// Institution settings (A10): academic calendar, notification switches,
// "Update password", and institution details.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy, setupPasswordToggle } from '/js/core/forms.js';

const SEMESTER_LABEL = { first: 'First semester', second: 'Second semester', midyear: 'Midyear' };

const calendarForm = document.getElementById('calendar-form');
const notifyForm = document.getElementById('notify-form');
const institutionForm = document.getElementById('institution-form');
let data = null; // last response from GET /api/admin/settings
let calendarBefore = null;    // what each form showed after loading (for "Save these changes?")
let institutionBefore = null;

const termName = (year, semester) => `AY ${year.replace('-', '–')} · ${SEMESTER_LABEL[semester]}`;
const manilaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
/** "2026-11-10" -> "November 10, 2026" (a plain date, no time-zone shift). */
function longDate(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
}

/** Shows server errors under fields, or in a pop-up if no field matches. */
async function showError(error, form, title) {
  const first = error.details && showFieldErrors(form, error.details);
  if (first) first.focus();
  else await showDialog({ title, message: error.message, confirmText: 'Close' });
}

// ---------------- academic calendar ----------------
function selectedTerm() {
  const f = calendarForm.elements;
  return data.terms.find((t) => t.academicYear === f.academicYear.value && t.semester === f.semester.value) || null;
}

/** Fills dates and status from the chosen term (or blanks for a new one). */
function fillTermFields() {
  const f = calendarForm.elements;
  const term = selectedTerm();
  f.enrollmentOpens.value = term ? term.enrollmentOpens || '' : '';
  f.enrollmentCloses.value = term ? term.enrollmentCloses || '' : '';
  f.enrollmentStatus.value = term ? term.enrollmentStatus : 'closed';

  const note = document.getElementById('term-note');
  const isCurrent = term && term.isCurrent;
  note.hidden = Boolean(isCurrent);
  if (!isCurrent) {
    const name = termName(f.academicYear.value, f.semester.value);
    note.textContent = term
      ? `Saving makes ${name} the current term for everyone.`
      : `${name} does not exist yet. Saving creates it and makes it the current term for everyone.`;
  }
  updateStatusHint();
}

/** Explains in words what the chosen status and dates mean for students. */
function updateStatusHint() {
  const f = calendarForm.elements;
  const hint = document.getElementById('status-hint');
  const opens = f.enrollmentOpens.value;
  const closes = f.enrollmentCloses.value;
  const today = manilaToday();
  if (f.enrollmentStatus.value === 'closed') {
    hint.textContent = 'Students cannot submit applications.';
  } else if (!opens || !closes) {
    hint.textContent = 'Set both dates before opening enrollment.';
  } else if (today < opens) {
    hint.textContent = `Students can apply from ${longDate(opens)}.`;
  } else if (today > closes) {
    hint.textContent = `The period ended on ${longDate(closes)}, so students cannot apply.`;
  } else {
    hint.textContent = `Students can apply until ${longDate(closes)}.`;
  }
  f.enrollmentStatus.dataset.status = f.enrollmentStatus.value;
}

function renderCalendar() {
  const f = calendarForm.elements;
  f.academicYear.replaceChildren(...data.yearOptions.map((y) => new Option(y.replace('-', '–'), y)));
  const current = data.currentTerm;
  if (current) {
    f.academicYear.value = current.academicYear;
    f.semester.value = current.semester;
  }
  f.defaultSectionCapacity.value = data.defaultSectionCapacity;
  f.irregularMaxUnits.value = data.irregularMaxUnits || '';
  fillTermFields();
  calendarBefore = snapshotForm(calendarForm);
}

calendarForm.elements.academicYear.addEventListener('change', fillTermFields);
calendarForm.elements.semester.addEventListener('change', fillTermFields);
['enrollmentOpens', 'enrollmentCloses', 'enrollmentStatus'].forEach((name) =>
  calendarForm.elements[name].addEventListener('change', updateStatusHint));

calendarForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(calendarForm);
  const f = calendarForm.elements;
  const body = {
    academicYear: f.academicYear.value,
    semester: f.semester.value,
    enrollmentOpens: f.enrollmentOpens.value,
    enrollmentCloses: f.enrollmentCloses.value,
    enrollmentStatus: f.enrollmentStatus.value,
    defaultSectionCapacity: Number(f.defaultSectionCapacity.value),
    irregularMaxUnits: f.irregularMaxUnits.value.trim(),
  };

  // Quick checks before asking the server.
  const problems = {};
  if (body.enrollmentOpens && body.enrollmentCloses && body.enrollmentCloses < body.enrollmentOpens) {
    problems.enrollmentCloses = 'The closing date must be on or after the opening date.';
  }
  if (body.enrollmentStatus === 'open' && (!body.enrollmentOpens || !body.enrollmentCloses)) {
    problems.enrollmentStatus = 'Set both enrollment dates before opening enrollment.';
  }
  if (!Number.isInteger(body.defaultSectionCapacity) || body.defaultSectionCapacity < 1 || body.defaultSectionCapacity > 200) {
    problems.defaultSectionCapacity = 'Capacity must be 1 to 200 students.';
  }
  if (Object.keys(problems).length) {
    showFieldErrors(calendarForm, problems).focus();
    return;
  }

  // Changing the current term affects everyone, so ask first.
  const term = selectedTerm();
  if (!term || !term.isCurrent) {
    const name = termName(body.academicYear, body.semester);
    const yes = await showDialog({
      title: `Make ${name} the current term?`,
      message: 'Both portals will switch to this term: the header, dashboards, sections, the student directory, '
        + 'and the term students apply for. Applications from other terms are kept.',
      confirmText: 'Switch term',
      cancelText: 'Cancel',
    });
    if (!yes) return;
    } else if (!(await confirmChanges(calendarForm, calendarBefore, { subject: `Academic calendar · ${term.label || termName(body.academicYear, body.semester)}` }))) {
    return;
  }

  const button = document.getElementById('calendar-submit');
  setBusy(button, true, 'Saving...');
  try {
    const result = await api.put('/api/admin/settings/calendar', body);
    if (result.switched) {
      await showDialog({
        title: 'Current term changed.',
        message: `${result.label} is now the current term. The page will reload to show it everywhere.`,
        confirmText: 'Reload',
      });
      window.location.reload();
      return;
    }
    data = await api.get('/api/admin/settings');
    renderCalendar();
    await showDialog({ title: 'Academic calendar saved.', message: `${result.label} was updated.`, confirmText: 'Done' });
  } catch (error) {
    await showError(error, calendarForm, 'The calendar was not saved.');
  } finally {
    setBusy(button, false);
  }
});

// ---------------- notifications (saved as soon as a box is ticked) ----------------
let savedTimer = null; // hides "Saved." after a few seconds
function renderNotifications() {
  for (const [name, value] of Object.entries(data.notifications)) notifyForm.elements[name].checked = value;
}

notifyForm.addEventListener('change', async (event) => {
  const box = event.target;
  if (box.disabled) return;
  const status = document.getElementById('notify-status');
  const boxes = [notifyForm.elements.notifyAdminsNewApplication, notifyForm.elements.notifyStudentsStatusChange];
  boxes.forEach((b) => { b.disabled = true; });
  status.textContent = 'Saving…';
  try {
    await api.put('/api/admin/settings/notifications', {
      notifyAdminsNewApplication: boxes[0].checked,
      notifyStudentsStatusChange: boxes[1].checked,
    });
    data.notifications = { notifyAdminsNewApplication: boxes[0].checked, notifyStudentsStatusChange: boxes[1].checked };
        status.textContent = 'Saved.';
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { status.textContent = ''; }, 3000);
  } catch (error) {
    box.checked = !box.checked; // put the box back the way it was
    status.textContent = '';
    await showDialog({ title: 'The setting was not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    boxes.forEach((b) => { b.disabled = false; });
  }
});

// ---------------- institution details ----------------
function renderInstitution() {
  for (const [name, value] of Object.entries(data.institution)) institutionForm.elements[name].value = value;
    institutionBefore = snapshotForm(institutionForm);
}

institutionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(institutionForm);
  const body = Object.fromEntries(
    Object.keys(data.institution).map((name) => [name, institutionForm.elements[name].value.trim()])
  );
  const missing = Object.fromEntries(Object.entries(body).filter(([, v]) => !v).map(([k]) => [k, 'This is required.']));
  if (Object.keys(missing).length) {
    showFieldErrors(institutionForm, missing).focus();
    return;
  }
  if (!(await confirmChanges(institutionForm, institutionBefore, { subject: 'Institution details' }))) return;
  const button = document.getElementById('institution-submit');
  setBusy(button, true, 'Saving...');
  try {
    const result = await api.put('/api/admin/settings/institution', body);
    data.institution = body;
    institutionBefore = snapshotForm(institutionForm); 
    await showDialog({
      title: result.changed.length ? 'Institution details saved.' : 'Nothing to save.',
      message: result.changed.length
        ? 'Pages show the new details the next time they load.'
        : 'No details were changed.',
      confirmText: 'Done',
    });
  } catch (error) {
    await showError(error, institutionForm, 'The details were not saved.');
  } finally {
    setBusy(button, false);
  }
});

// ---------------- update password ----------------
const passwordDialog = document.getElementById('password-dialog');
const passwordForm = document.getElementById('password-form');

// The same rules the server enforces (backend/utils/security.js).
const RULES = [
  { id: 'length', test: (p) => p.length >= 12 },
  { id: 'upper', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', test: (p) => /[a-z]/.test(p) },
  { id: 'number', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

function updateRules() {
  const value = passwordForm.elements.password.value;
  for (const rule of RULES) {
    const item = passwordForm.querySelector(`[data-rule="${rule.id}"]`);
    const met = rule.test(value);
    item.classList.toggle('is-met', met);
    item.querySelector('.visually-hidden').textContent = met ? '(done)' : '(not yet)';
  }
}

setupPasswordToggle(passwordForm.elements.currentPassword, document.getElementById('toggle-current'));
setupPasswordToggle(passwordForm.elements.password, document.getElementById('toggle-new'));
passwordForm.elements.password.addEventListener('input', updateRules);

document.getElementById('password-button').addEventListener('click', () => {
  passwordForm.reset();
  clearFieldErrors(passwordForm);
  updateRules();
  openStaticDialog(passwordDialog);
  passwordForm.elements.currentPassword.focus();
});

passwordForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(passwordForm);
  const f = passwordForm.elements;
  const body = {
    currentPassword: f.currentPassword.value,
    password: f.password.value,
    confirmPassword: f.confirmPassword.value,
  };
  const problems = {};
  if (!body.currentPassword) problems.currentPassword = 'Enter your current password.';
  if (!RULES.every((rule) => rule.test(body.password))) problems.password = 'Your new password does not meet all the rules below.';
  if (body.password !== body.confirmPassword) problems.confirmPassword = 'The two passwords do not match.';
  if (Object.keys(problems).length) {
    showFieldErrors(passwordForm, problems).focus();
    return;
  }
  const button = document.getElementById('password-submit');
  setBusy(button, true, 'Updating...');
  try {
    await api.post('/api/account/password', body);
    passwordDialog.close();
    passwordForm.reset();
    await showDialog({
      title: 'Password updated.',
      message: 'Use your new password the next time you sign in. Your other devices were signed out.',
      confirmText: 'Done',
    });
  } catch (error) {
    await showError(error, passwordForm, 'The password was not changed.');
  } finally {
    setBusy(button, false);
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'settings' });
  try {
    data = await api.get('/api/admin/settings');
  } catch (error) {
    await showDialog({ title: 'Settings could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  renderCalendar();
  renderNotifications();
  renderInstitution();
}

main();