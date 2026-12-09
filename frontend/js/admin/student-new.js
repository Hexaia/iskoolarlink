// frontend/js/admin/student-new.js
// Add new student (A13). Creates the student record and sends the normal
// invitation email, so the student activates the account themselves.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, gateSubmit } from '/js/core/forms.js';

const form = document.getElementById('add-form');
let programs = [];

const formatDateTime = (iso) => new Date(iso).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
});

/** Program choices follow the chosen department. */
function fillPrograms(departmentId) {
  const select = form.elements.programId;
  select.replaceChildren(new Option(departmentId ? 'Choose a program' : 'Choose a department first', ''));
  programs
    .filter((p) => String(p.departmentId) === String(departmentId))
    .forEach((p) => select.append(new Option(p.name, p.id)));
}

async function loadOptions() {
  const options = await api.get('/api/admin/students/options');
  programs = options.programs;
  options.departments.forEach((d) =>
    form.elements.departmentId.append(new Option(`${d.code} · ${d.name}`, d.id)));

  // "AY 2026–2027 · First semester" -> "2026–2027" and "First semester"
  const label = options.currentTerm ? options.currentTerm.label.replace('AY ', '') : '';
  const [year, semester] = label.split(' · ');
  document.getElementById('add-year').value = year || 'No current term';
  document.getElementById('add-semester').value = semester || 'Set one in Settings';
}

form.elements.departmentId.addEventListener('change', (event) => fillPrograms(event.target.value));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(form);
  const f = form.elements;
  const value = (name) => f[name].value.trim();

  const data = {
    firstName: value('firstName'),
    middleName: value('middleName'),
    lastName: value('lastName'),
    studentNumber: value('studentNumber'),
    birthDate: f.birthDate.value,
    gender: f.gender.value,
    email: value('email'),
    contactNumber: value('contactNumber'),
    homeAddress: value('homeAddress'),
    emergencyName: value('emergencyName'),
    emergencyRelationship: value('emergencyRelationship'),
    emergencyNumber: value('emergencyNumber'),
    departmentId: f.departmentId.value ? Number(f.departmentId.value) : '',
    programId: f.programId.value ? Number(f.programId.value) : '',
    yearLevel: f.yearLevel.value ? Number(f.yearLevel.value) : '',
  };

  // Quick check for empty required fields before asking the server.
  const required = {
    firstName: 'First name is required.', lastName: 'Last name is required.',
    birthDate: 'Enter the date of birth.', email: 'Enter an email address.',
    contactNumber: 'Enter a contact number.', homeAddress: 'Enter the home address.',
    emergencyName: 'Enter an emergency contact name.', emergencyRelationship: 'Enter the relationship, e.g. Mother.',
    emergencyNumber: 'Enter an emergency number.', departmentId: 'Choose a department.',
    programId: 'Choose a program.', yearLevel: 'Choose a year level.',
  };
  const missing = Object.fromEntries(Object.entries(required).filter(([name]) => !data[name]));
  if (Object.keys(missing).length) {
    showFieldErrors(form, missing).focus();
    return;
  }

  const button = document.getElementById('add-submit');
  setBusy(button, true, 'Creating...');
  try {
    const { student } = await api.post('/api/admin/students', data);
    const name = `${data.firstName} ${data.lastName}`;
    await showDialog({
      title: 'Student record created.',
      message: student.emailDelivered
        ? `${name} was added with Student ID ${student.studentNumber}. An invitation was emailed to ${student.email} so they can set a password. The link expires ${formatDateTime(student.expiresAt)}.`
        : `${name} was added with Student ID ${student.studentNumber}. Email is in test mode, so the invitation link was printed in the server terminal instead of being emailed. It expires ${formatDateTime(student.expiresAt)}.`,
      confirmText: 'View student profile',
    });
    window.location.href = `/pages/admin/student.html?id=${student.studentId}`;
  } catch (error) {
    const first = error.details && showFieldErrors(form, error.details);
    if (first) first.focus();
    else await showDialog({ title: 'The student record was not created.', message: error.message, confirmText: 'Close' });
    setBusy(button, false);
  }
});

// "Create student record" stays gray until the form is complete (revision 8).
// Phone numbers: the digits of a PH mobile (09…, 9…, +63 9…) or a landline.
const digits = (name) => form.elements[name].value.replace(/\D/g, '');
const isMobile = (d) => /^(63|0)?9\d{9}$/.test(d);
const isPhone = (d) => isMobile(d) || /^(63|0)?[2-8]\d{7,9}$/.test(d);

async function main() {
  await initPortal({ role: 'admin', active: 'students' });
  try {
    await loadOptions();
  } catch (error) {
    await showDialog({ title: 'The form could not load.', message: error.message, confirmText: 'Close' });
  }
  gateSubmit(form, document.getElementById('add-submit'), {
    checks: [
      ['Student ID in the format 2026-00142', () => {
        const typed = form.elements.studentNumber.value.trim();
        return !typed || /^\d{4}-?\d{5}$/.test(typed); // blank = the next number automatically
      }],
      ['a valid mobile number', () => isMobile(digits('contactNumber'))],
      ['a valid emergency number', () => isPhone(digits('emergencyNumber'))],
    ],
  });
}

main();