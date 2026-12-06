// frontend/js/student/profile.js
// My profile (S02): personal and academic information, the profile photo,
// and "Edit personal details" (contact details only, EDITPROFILE).

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const STATUS = {
  enrolled: 'Enrolled',
  approved: 'Approved',
  under_review: 'Under Review',
  pending: 'Pending',
  for_compliance: 'For Compliance',
  rejected: 'Not approved',
  not_submitted: 'Application not submitted',
  not_applied: 'Not yet applied',
  dropped: 'Dropped',
  withdrawn: 'Withdrawn',
};
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };
const YEAR_SHORT = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year', 5: '5th year', 6: '6th year' };

let profile = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
/** "2008-03-14" -> "March 14, 2008" (a plain date, no time-zone shift). */
function formatBirth(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
}
function fillFacts(dl, pairs) {
  dl.replaceChildren();
  for (const [label, value] of pairs) {
    const item = el('div', 'profile-fact');
    item.append(el('dt', '', label), el('dd', '', value || '—'));
    dl.append(item);
  }
}

// ---------------- rendering ----------------
function renderPhoto() {
  const s = profile.student;
  const img = document.getElementById('photo-img');
  const box = document.getElementById('photo-box');
  box.classList.toggle('has-photo', s.hasPhoto);
  img.hidden = !s.hasPhoto;
  if (s.hasPhoto) {
    img.src = `/api/student/profile/photo?v=${Date.now()}`; // new address = no stale browser copy
    img.alt = `Profile photo of ${s.firstName} ${s.lastName}`;
  } else {
    img.removeAttribute('src');
  }
  document.getElementById('photo-upload-title').textContent = s.hasPhoto ? 'Change photo' : 'Upload profile photo';
  document.getElementById('photo-hint').textContent = `JPG or PNG · Up to ${profile.photoMaxMb} MB`;
  document.getElementById('photo-remove').hidden = !s.hasPhoto;
}

function render() {
  const { student: s, currentTerm, currentStatus } = profile;
  const name = [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');
  document.getElementById('profile-name').textContent = name;
  document.getElementById('profile-meta').textContent =
    [s.studentNumber ? `Student ID ${s.studentNumber}` : 'Student ID given when your enrollment is approved',
      s.departmentCode, YEAR_WORD[s.yearLevel]].filter(Boolean).join(' · ');
  document.getElementById('profile-program').textContent = s.programName || '';
  renderPhoto();

  fillFacts(document.getElementById('name-facts'), [
    ['First name', s.firstName],
    ['Middle name', s.middleName],
    ['Last name', s.lastName],
  ]);
  fillFacts(document.getElementById('personal-facts'), [
    ['Date of birth', formatBirth(s.birthDate)],
    ['Gender', s.gender],
    ['Contact number', s.contactNumber],
    ['Email address', s.email],
    ['Home address', s.homeAddress],
    ['Emergency contact', [s.emergencyName, s.emergencyRelationship, s.emergencyNumber].filter(Boolean).join(' · ')],
  ]);
  fillFacts(document.getElementById('academic-facts'), [
    ['Department', s.departmentCode ? `${s.departmentCode} · ${s.departmentName}` : ''],
    ['Program', s.programName],
    ['Academic year / semester', currentTerm ? currentTerm.label.replace('AY ', '') : ''],
    ['Year level / status', [YEAR_SHORT[s.yearLevel], STATUS[currentStatus] || currentStatus].filter(Boolean).join(' · ')],
  ]);
  document.getElementById('correction-note').textContent =
    `Need a correction to your official record? Contact the ${profile.registrarOffice}.`;
  document.getElementById('edit-button').disabled = false;
}

async function load() {
  profile = await api.get('/api/student/profile');
  render();
}

// ---------------- photo ----------------
const picker = document.getElementById('photo-picker');
document.getElementById('photo-upload').addEventListener('click', () => picker.click());

picker.addEventListener('change', async () => {
  const file = picker.files[0];
  picker.value = ''; // so choosing the same file again still triggers "change"
  if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type)) {
    await showDialog({ title: 'Choose a JPG or PNG photo.', message: `“${file.name}” is not a JPG or PNG image.`, confirmText: 'Close' });
    return;
  }
  if (file.size > profile.photoMaxMb * 1024 * 1024) {
    await showDialog({ title: 'That photo is too large.', message: `Choose a photo up to ${profile.photoMaxMb} MB.`, confirmText: 'Close' });
    return;
  }
  const button = document.getElementById('photo-upload');
  button.disabled = true;
  document.getElementById('photo-upload-title').textContent = 'Uploading…';
  try {
    await api.upload('/api/student/profile/photo', file);
    profile.student.hasPhoto = true;
  } catch (error) {
    await showDialog({ title: 'The photo was not uploaded.', message: error.message, confirmText: 'Close' });
  } finally {
    button.disabled = false;
    renderPhoto();
  }
});

document.getElementById('photo-remove').addEventListener('click', async () => {
  const yes = await showDialog({
    title: 'Remove your profile photo?',
    message: 'You can upload a new one at any time.',
    confirmText: 'Remove photo',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  try {
    await api.delete('/api/student/profile/photo');
    profile.student.hasPhoto = false;
    renderPhoto();
  } catch (error) {
    await showDialog({ title: 'The photo was not removed.', message: error.message, confirmText: 'Close' });
  }
});

// ---------------- edit personal details ----------------
const editDialog = document.getElementById('edit-dialog');
const editForm = document.getElementById('edit-form');
const FIELDS = ['contactNumber', 'homeAddress', 'emergencyName', 'emergencyRelationship', 'emergencyNumber'];

document.getElementById('edit-button').addEventListener('click', () => {
  clearFieldErrors(editForm);
  for (const name of FIELDS) editForm.elements[name].value = profile.student[name] || '';
  openStaticDialog(editDialog);
  editForm.elements.contactNumber.focus();
});

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(editForm);
  const data = Object.fromEntries(FIELDS.map((name) => [name, editForm.elements[name].value.trim()]));
  const missing = Object.fromEntries(FIELDS.filter((n) => !data[n]).map((n) => [n, 'This is required.']));
  if (Object.keys(missing).length) {
    showFieldErrors(editForm, missing).focus();
    return;
  }
  const button = document.getElementById('edit-submit');
  setBusy(button, true, 'Saving...');
  try {
    const result = await api.patch('/api/student/profile', data);
    editDialog.close();
    await load();
    await showDialog({
      title: result.changed.length ? 'Personal details saved.' : 'Nothing to save.',
      message: result.changed.length ? 'Your contact details were updated.' : 'No details were changed.',
      confirmText: 'Done',
    });
  } catch (error) {
    const first = error.details && showFieldErrors(editForm, error.details);
    if (first) first.focus();
    else await showDialog({ title: 'Your details were not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'student', active: 'profile' });
  try {
    await load();
  } catch (error) {
    document.getElementById('profile-name').textContent = 'Your profile could not load';
    await showDialog({ title: 'Your profile could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();