// frontend/js/admin/student-profile.js
// Student profile (A11): record card, personal and academic information,
// enrollment history, "Edit information", and archive / restore.
// Opened from the directory as /pages/admin/student.html?id=<student id>.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const STATUS = {
  enrolled: 'Enrolled',
  approved: 'Approved',
  under_review: 'Under Review',
  pending: 'Pending',
  for_compliance: 'For Compliance',
  rejected: 'Rejected',
  draft: 'Draft',
  not_submitted: 'Draft',
  not_applied: 'Not applied',
  dropped: 'Dropped',
  withdrawn: 'Withdrawn',
};
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };
const YEAR_SHORT = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year', 5: '5th year', 6: '6th year' };
const ACCOUNT = {
  active: 'Sign-in account active',
  invited: 'Invitation sent, not yet accepted',
  deactivated: 'Sign-in account deactivated',
};
const MANILA = { timeZone: 'Asia/Manila' };

const studentId = Number(new URLSearchParams(window.location.search).get('id'));
let profile = null;   // last response from the server
let options = null;   // departments and programs for the edit form
let before = null;    // what the edit form showed when it opened (for "Save these changes?")

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const formatDate = (iso) => (iso
  ? new Date(iso).toLocaleDateString('en-PH', { ...MANILA, month: 'long', day: 'numeric', year: 'numeric' })
  : '—');
/** "2008-03-14" -> "March 14, 2008" (a plain date, no time zone shift). */
function formatBirth(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
}
const fullName = (s) => [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');

/** Adds "label / value" pairs to a <dl>. Empty values show as "—". */
function fillFacts(dl, pairs) {
  dl.replaceChildren();
  for (const [label, value] of pairs) {
    const item = el('div', 'profile-fact');
    item.append(el('dt', '', label), el('dd', '', value || '—'));
    dl.append(item);
  }
}

// ---------------- rendering ----------------
function render() {
  const { student: s, currentTerm, currentStatus, enrollmentHistory } = profile;
  const name = fullName(s);
  document.title = `${name} – IskoolarLink Administrator`;
  document.getElementById('page-name').textContent = name;
  document.getElementById('crumb-id').textContent = s.studentNumber;
  document.getElementById('record-name').textContent = name;

  const statusText = s.isArchived ? 'Archived' : STATUS[currentStatus] || currentStatus;
  document.getElementById('record-meta').textContent = [
    s.studentNumber, s.departmentCode, YEAR_WORD[s.yearLevel], statusText,
  ].filter(Boolean).join(' · ');
  document.getElementById('record-account').textContent =
    `${ACCOUNT[s.accountStatus] || s.accountStatus} · ${s.email}`;

  // Buttons depend on whether the record is archived.
  document.getElementById('edit-button').hidden = s.isArchived;
  document.getElementById('archive-button').hidden = s.isArchived;
  const irregularButton = document.getElementById('irregular-button');
  irregularButton.hidden = s.isArchived;
  irregularButton.textContent = s.isIrregular ? 'Mark as regular' : 'Mark as irregular';
  document.getElementById('restore-button').hidden = !s.isArchived;
  document.getElementById('crumb-directory').href =
    s.isArchived ? '/pages/admin/students.html?view=archive' : '/pages/admin/students.html';

  const note = document.getElementById('record-note');
  note.hidden = !s.isArchived;
  if (s.isArchived) {
    note.textContent = `Archived on ${formatDate(s.archivedAt)}${s.archivedByName ? ` by ${s.archivedByName}` : ''}. `
      + 'The student cannot sign in while the record is archived. Restore it to make changes.';
  }

  fillFacts(document.getElementById('personal-facts'), [
    ['First name', s.firstName],
    ['Middle name', s.middleName],
    ['Last name', s.lastName],
    ['Date of birth', formatBirth(s.birthDate)],
    ['Gender', s.gender],
    ['Contact number', s.contactNumber],
    ['Email address', s.email],
    ['Home address', s.homeAddress],
    ['Emergency contact', [s.emergencyName, s.emergencyRelationship].filter(Boolean).join(' · ')],
    ['Emergency number', s.emergencyNumber],
  ]);

  fillFacts(document.getElementById('academic-facts'), [
    ['Department', s.departmentCode ? `${s.departmentCode} · ${s.departmentName}` : ''],
    ['Program', s.programName],
    ['Academic year / semester', currentTerm ? currentTerm.label.replace('AY ', '') : ''],
    ['Year level / status', [YEAR_SHORT[s.yearLevel], s.isIrregular ? 'Irregular' : 'Regular', statusText].filter(Boolean).join(' · ')],
  ]);

  const list = document.getElementById('history');
  list.replaceChildren();
  if (enrollmentHistory.length === 0) {
    list.append(el('li', 'history-empty', 'No enrollment applications yet.'));
  }
  for (const h of enrollmentHistory) {
    const status = h.enrollmentStatus || h.applicationStatus;
    const row = el('li', 'history-row');
    const state = el('span', 'review-status history-status', STATUS[status] || status);
    state.dataset.status = status;
    row.append(
      el('span', 'history-term', h.termLabel.replace('AY ', '')),
      el('span', 'history-ref', h.referenceNo || 'Not submitted'),
      state
    );
    if (h.referenceNo) {
      const link = el('a', 'manage-link', 'View application →');
      link.href = `/pages/admin/review.html?id=${h.applicationId}`;
      row.append(link);
    } else {
      row.append(el('span', 'history-detail', 'Draft only'));
    }
    if (h.sectionName) row.append(el('span', 'history-detail is-wide', `Section ${h.sectionName}`));
    list.append(row);
  }
}

async function load() {
  profile = await api.get(`/api/admin/students/${studentId}`);
  render();
}

// ---------------- edit information ----------------
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');

function fillProgramChoices(departmentId, selected) {
  const select = editForm.elements.programId;
  select.replaceChildren(new Option('Not chosen', ''));
  options.programs
    .filter((p) => String(p.departmentId) === String(departmentId))
    .forEach((p) => select.append(new Option(p.name, p.id)));
  // Keep a program that has since been closed, so it is not lost by accident.
  const s = profile.student;
  if (selected && !select.querySelector(`option[value="${selected}"]`) && String(selected) === String(s.programId)) {
    select.append(new Option(`${s.programName} (closed)`, s.programId));
  }
  select.value = selected ? String(selected) : '';
}

async function openEdit() {
  if (!options) {
    try {
      options = await api.get('/api/admin/students/options');
      const dept = editForm.elements.departmentId;
      options.departments.forEach((d) => dept.append(new Option(`${d.code} · ${d.name}`, d.id)));
    } catch (error) {
      await showDialog({ title: 'The form could not load.', message: error.message, confirmText: 'Close' });
      return;
    }
  }
  const s = profile.student;
  clearFieldErrors(editForm);
  const f = editForm.elements;
  f.firstName.value = s.firstName || '';
  f.middleName.value = s.middleName || '';
  f.lastName.value = s.lastName || '';
  f.birthDate.value = s.birthDate || '';
  f.gender.value = s.gender || '';
  f.contactNumber.value = s.contactNumber || '';
  f.homeAddress.value = s.homeAddress || '';
  f.emergencyName.value = s.emergencyName || '';
  f.emergencyRelationship.value = s.emergencyRelationship || '';
  f.emergencyNumber.value = s.emergencyNumber || '';
  f.departmentId.value = s.departmentId ? String(s.departmentId) : '';
  fillProgramChoices(s.departmentId, s.programId);
  f.yearLevel.value = s.yearLevel ? String(s.yearLevel) : '';

  // Locked while an application is in review or the student is enrolled.
  const locked = profile.academicLocked;
  for (const name of ['departmentId', 'programId', 'yearLevel']) f[name].disabled = locked;
  const lockNote = document.getElementById('academic-locked');
  lockNote.hidden = !locked;
  lockNote.textContent = locked
    ? `Department, program and year level are locked. ${profile.blockers[0]}`
    : '';

  openStaticDialog(editDialog);
  before = snapshotForm(editForm);
  f.firstName.focus();
}

editForm.elements.departmentId.addEventListener('change', (event) => {
  fillProgramChoices(event.target.value, '');
});

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(editForm);
  const f = editForm.elements;
  const value = (name) => f[name].value.trim();
  const toId = (name) => (f[name].value ? Number(f[name].value) : null);

  const data = {
    firstName: value('firstName'),
    middleName: value('middleName'),
    lastName: value('lastName'),
    birthDate: f.birthDate.value,
    gender: f.gender.value,
    contactNumber: value('contactNumber'),
    homeAddress: value('homeAddress'),
    emergencyName: value('emergencyName'),
    emergencyRelationship: value('emergencyRelationship'),
    emergencyNumber: value('emergencyNumber'),
    departmentId: toId('departmentId'),
    programId: toId('programId'),
    yearLevel: toId('yearLevel'),
  };

  // Quick check for empty required fields before asking the server.
  const required = {
    firstName: 'First name is required.', lastName: 'Last name is required.',
    birthDate: 'Enter the date of birth.', contactNumber: 'Enter a contact number.',
    homeAddress: 'Enter the home address.', emergencyName: 'Enter an emergency contact name.',
    emergencyRelationship: 'Enter the relationship, e.g. Mother.', emergencyNumber: 'Enter an emergency number.',
  };
  const missing = Object.fromEntries(Object.entries(required).filter(([name]) => !data[name]));
  if (Object.keys(missing).length) {
    showFieldErrors(editForm, missing).focus();
    return;
  }

  const s = profile.student;
  const subject = `${s.lastName}, ${s.firstName}${s.studentNumber ? ` (${s.studentNumber})` : ''}`;
  if (!(await confirmChanges(editForm, before, { subject }))) return;
  const button = document.getElementById('edit-submit');
  setBusy(button, true, 'Saving...');
  try {
    const result = await api.patch(`/api/admin/students/${studentId}`, data);
    editDialog.close();
    await load();
    await showDialog({
      title: result.changed.length ? 'Student record updated.' : 'Nothing to save.',
      message: result.changed.length
        ? 'The change is recorded in the activity history.'
        : 'No details were changed.',
      confirmText: 'Done',
    });
  } catch (error) {
    const first = error.details && showFieldErrors(editForm, error.details);
    if (first) first.focus();
    else await showDialog({ title: 'The changes were not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- archive / restore ----------------
const archiveDialog = document.getElementById('archive-dialog');
const archiveForm = document.getElementById('archive-form');
let archiveMode = 'archive';

async function openArchive(mode) {
  if (mode === 'archive' && !profile.canArchive) {
    await showDialog({
      title: 'This record can’t be archived yet.',
      message: profile.blockers.join(' '),
      confirmText: 'Close',
    });
    return;
  }
  archiveMode = mode;
  const s = profile.student;
  document.getElementById('archive-title').textContent =
    mode === 'archive' ? 'Archive student record?' : 'Restore student record?';
  document.getElementById('archive-text').textContent = mode === 'archive'
    ? 'This hides the record from the active directory. Official enrollment history will be retained.'
    : 'This returns the record to the active directory, and the student can sign in again.';
  document.getElementById('archive-who').textContent = `${fullName(s)} · ${s.studentNumber}`;
  document.getElementById('archive-submit').textContent = mode === 'archive' ? 'Archive record' : 'Restore record';
  clearFieldErrors(archiveForm);
  archiveForm.reset();
  openStaticDialog(archiveDialog);
  archiveForm.elements.reason.focus();
}

archiveForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(archiveForm);
  const reason = archiveForm.elements.reason.value.trim();
  if (reason.length < 5) {
    showFieldErrors(archiveForm, { reason: 'Please give a short reason (at least 5 characters).' }).focus();
    return;
  }
  const button = document.getElementById('archive-submit');
  setBusy(button, true, archiveMode === 'archive' ? 'Archiving...' : 'Restoring...');
  try {
    const result = await api.post(`/api/admin/students/${studentId}/${archiveMode}`, { reason });
    archiveDialog.close();
    await load();
    if (archiveMode === 'archive') {
      await showDialog({
        title: 'Record archived.',
        message: 'It no longer appears in the directory. You can find it under “View archive”.',
        confirmText: 'Done',
      });
    } else {
      await showDialog({
        title: 'Record restored.',
        message: result.needsNewInvitation
          ? 'This student never accepted the invitation, and the old link was cancelled when the record was archived. Send a new one from User Management (Manage → Resend invitation).'
          : 'The record is back in the directory and the student can sign in again.',
        confirmText: 'Done',
      });
    }
  } catch (error) {
    const first = error.details && showFieldErrors(archiveForm, error.details);
    if (first) first.focus();
    else {
      archiveDialog.close();
      await showDialog({ title: 'That did not work.', message: error.message, confirmText: 'Close' });
      await load();
    }
  } finally {
    setBusy(button, false);
  }
});
// ---------------- regular / irregular (revision 7B) ----------------
async function toggleIrregular() {
  const s = profile.student;
  const makeIrregular = !s.isIrregular;
  const name = `${s.firstName} ${s.lastName}`;
  const yes = await showDialog({
    title: makeIrregular ? `Mark ${name} as irregular?` : `Mark ${name} as regular?`,
    message: makeIrregular
      ? 'Irregular students choose their own classes (one class per subject, from any section) in their enrollment application, and are enrolled in exactly those classes when you approve it. An enrollment already approved this term is not changed.'
      : 'Regular students are assigned to one section and get all of its classes. Classes chosen in an application that is not yet approved will be ignored. An enrollment already approved this term is not changed.',
    confirmText: makeIrregular ? 'Mark as irregular' : 'Mark as regular',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  const button = document.getElementById('irregular-button');
  setBusy(button, true, 'Saving...');
  try {
    await api.patch(`/api/admin/students/${studentId}/irregular`, { irregular: makeIrregular });
    await load();
  } catch (error) {
    await showDialog({ title: 'The change was not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
    render();
  }
}
// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'students' });
  if (!Number.isInteger(studentId) || studentId < 1) {
    document.getElementById('record-name').textContent = 'Student not found';
    return;
  }
  try {
    await load();
  } catch (error) {
    document.getElementById('record-name').textContent = 'Student not found';
    await showDialog({ title: 'The profile could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  document.getElementById('edit-button').addEventListener('click', openEdit);
  document.getElementById('archive-button').addEventListener('click', () => openArchive('archive'));
  document.getElementById('irregular-button').addEventListener('click', toggleIrregular);
  document.getElementById('restore-button').addEventListener('click', () => openArchive('restore'));
}

main();