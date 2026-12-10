// frontend/js/student/enrollment.js
// The student's enrollment application (E01–E06), all on one page:
//   step 1 personal information   step 2 department & program (fixed for admitted freshmen)
//   step 3 academic details (fixed for freshmen)  step 4 upload requirements
//   step 5 review & submit        then the "submitted" screen (E06)
// "Continue" saves the step on the server first, so leaving halfway keeps
// the answers ("Save and exit"). Every rule is checked again by the server.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';
import { renderChosenClasses } from '/js/core/chosen-classes.js';
import { setupClassPicker } from '/js/student/class-picker.js';

const YEAR = ['', '1st year', '2nd year', '3rd year', '4th year', '5th year', '6th year'];
const TYPE = { new: 'New Student', continuing: 'Continuing Student', transferee: 'Transferee' };
const STATUS = {
  pending: ['Submitted · waiting for review', 'The registrar will check your information and requirements.'],
  under_review: ['Under review', 'The registrar is reviewing your application.'],
  for_compliance: ['Corrections needed', 'The registrar asked for corrections. Update the items below and submit again.'],
  approved: ['Approved', 'Your application was approved. Your section will be assigned next.'],
  rejected: ['Not approved', 'Your application was not approved.'],
};

let state = null;   // the latest GET /api/student/application response
let step = 1;       // the step on screen
let picker = null;  // the class picker (irregular students only)

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function formatDate(iso) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
}
function formatDateTime(iso) {
  return new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'long', timeStyle: 'short' }).replace(' at ', ' · ');
}

async function load() {
  state = await api.get('/api/student/application');
}

// =================== which screen to show ===================
function render() {
  const { application, window: enrollWindow, editable, term } = state;
  const notice = $('enroll-notice');
  notice.hidden = true;
  notice.className = 'alert enroll-notice';

  // A submitted application that cannot be edited: show its status.
  const submitted = application && application.status !== 'draft';
  $('status-panel').hidden = !submitted;
  if (submitted) {
    let [title, text] = STATUS[application.status] || [application.status, ''];
    if (application.status === 'approved' && state.irregular) {
      text = 'Your application was approved. You are officially enrolled in your chosen classes.';
    }    $('status-reference').textContent = application.referenceNo;
    $('status-title').textContent = title;
    $('status-text').textContent = application.status === 'rejected' && application.decisionReason
      ? `${text} Reason: ${application.decisionReason}` : text;
  }
  if (application && application.status === 'for_compliance' && application.complianceNotes) {
    notice.hidden = false;
    notice.classList.add('alert-error');
    notice.textContent = `Registrar’s note: ${application.complianceNotes}`;
  } else if (!enrollWindow.open && (!application || application.status === 'draft')) {
    notice.hidden = false;
    notice.classList.add('alert-info');
    notice.textContent = `${enrollWindow.message} You can view your saved answers, but changes are not possible right now.`;
  }

  $('enroll-subtitle').textContent = term ? term.label : 'No current term';

  if (!editable) {
    // Read-only: the review page shows everything that was submitted.
    showStep(application ? 5 : 1, { readOnly: true });
    return;
  }
  // Continue where the student left off.
  showStep(application ? Math.min(application.currentStep, 5) : 1);
}

function showStep(n, { readOnly = false } = {}) {
  step = n;
  $('done-panel').hidden = true;
  $('stepper').hidden = false;
  document.querySelectorAll('[data-step-panel]').forEach((panel) => {
    panel.hidden = Number(panel.dataset.stepPanel) !== n;
  });
  const reached = state.application ? state.application.currentStep : 1;
  document.querySelectorAll('#stepper li').forEach((li) => {
    const s = Number(li.dataset.step);
    li.classList.toggle('is-done', s < n || (s < reached && s !== n));
    if (s === n) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  // A submitted application is no longer "a step", so only the term is shown.
  const sent = readOnly && state.application && state.application.status !== 'draft';
  if (state.term) $('enroll-subtitle').textContent = sent ? state.term.label : `${state.term.label}  /  Step ${n} of 5`;

  if (n === 1) fillStep1();
  if (n === 2) fillStep2();
  if (n === 3) fillStep3();
  if (n === 4) fillStep4();
  if (n === 5) fillStep5(readOnly);

  // Read-only pages keep the form fields locked.
  document.querySelectorAll('[data-step-panel] input, [data-step-panel] select, [data-step-panel] button')
    .forEach((field) => {
      if (!state.editable) field.disabled = true;
    });

  // Buttons under the step
  $('actions').hidden = readOnly;
  $('back-button').textContent = n === 1 ? 'Save and exit' : '← Back';
  $('next-button').textContent = n === 4 ? 'Review application →' : n === 5 ? 'Submit application' : 'Continue →';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// =================== steps 1–3: fill and save ===================
function fillStep1() {
  const form = $('step-1');
  clearFieldErrors(form);
  for (const name of ['firstName', 'middleName', 'lastName', 'birthDate', 'gender', 'contactNumber', 'email',
    'homeAddress', 'emergencyName', 'emergencyRelationship', 'emergencyNumber']) {
    form.elements[name].value = state.answers[name] || '';
  }
}

function fillStep2() {
  clearFieldErrors($('step-2'));
  // Admitted freshmen: the program is fixed by their admission (read-only).
  const admitted = state.admittedProgram;
  $('admitted-program').hidden = !admitted;
  $('program-chooser').hidden = Boolean(admitted);
  $('step-2-title').textContent = admitted ? 'Your program.' : 'Choose your path.';
  $('step-2-lead').textContent = admitted
    ? 'Freshmen enroll in the program on their Notice of Admission. To change programs, contact the Registrar’s Office.'
    : 'Select a department to see its available programs.';
  if (admitted) {
    $('admitted-department').textContent = `${admitted.departmentCode} · ${admitted.departmentName}`;
    $('admitted-name').textContent = `${admitted.code} · ${admitted.name}`;
    return;
  }
  const buttons = $('department-buttons');
  buttons.replaceChildren();
  for (const dept of state.departments) {
    const b = el('button', '', dept.code);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(dept.id === state.answers.departmentId));
    b.title = dept.name;
    b.addEventListener('click', () => {
      if (state.answers.departmentId !== dept.id) state.answers.programId = null;
      state.answers.departmentId = dept.id;
      fillStep2();
    });
    buttons.append(b);
  }
  const dept = state.departments.find((d) => d.id === state.answers.departmentId);
  $('department-banner').hidden = !dept;
  const list = $('program-list');
  list.querySelectorAll('label').forEach((n) => n.remove());
  if (!dept) return;
  $('department-code').textContent = dept.code;
  $('department-name').textContent = dept.name;
  for (const p of dept.programs) {
    const label = el('label', 'enroll-option');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'programId';
    radio.value = p.id;
    radio.checked = p.id === state.answers.programId;
    radio.addEventListener('change', () => { state.answers.programId = p.id; });
    label.append(radio, document.createTextNode(p.name));
    list.append(label);
  }
  if (!dept.programs.length) list.append(el('label', 'enroll-option', 'No programs are open in this department right now.'));
}

function fillStep3() {
  const form = $('step-3');
  clearFieldErrors(form);
  const term = state.term;
  $('academicYear').replaceChildren(new Option(term ? term.academicYear.replace('-', '–') : '—'));
  $('semester').replaceChildren(new Option(term ? term.semesterLabel : '—'));
  form.elements.yearLevel.value = state.answers.yearLevel || '';
    form.querySelectorAll('input[name="studentType"]').forEach((r) => { r.checked = r.value === state.answers.studentType; });
      // Incoming freshmen: always 1st year, New Student (read-only).
  if (state.freshman) {
    form.elements.yearLevel.disabled = true;
    form.querySelectorAll('input[name="studentType"]').forEach((r) => { r.disabled = true; });
  }
  $('step-3-lead').textContent = state.freshman
    ? 'As an incoming freshman, you enroll as a New Student in 1st year.'
    : 'Choose the year level and student type for this application.';
  fillClasses();
}
/** Irregular students: the chosen classes and the "Choose classes" button (revision 7B). */
function fillClasses() {
  $('irregular-block').hidden = !state.irregular;
  if (!state.irregular) return;
  renderChosenClasses($('chosen-classes'), state.classChoices, {
    emptyText: 'You have not chosen any classes yet. Choose them before you submit.',
  });
  $('choose-classes').textContent = state.classChoices && state.classChoices.classes.length ? 'Change classes' : 'Choose classes';
}

function openPicker() {
  if (!picker) {
    const programs = state.departments.flatMap((d) => d.programs.map((p) => ({ id: p.id, code: p.code })));
    picker = setupClassPicker({
      programs,
      onSaved: async (result) => {
        state.classChoices = result;
        fillClasses();
      },
    });
  }
  picker.open(state.classChoices, state.answers.programId);
}


/** Reads a step's form into an object for the server. */
function collect(n) {
  if (n === 1) {
    const f = $('step-1').elements;
    const data = {};
    for (const name of ['firstName', 'middleName', 'lastName', 'birthDate', 'gender', 'contactNumber', 'email',
      'homeAddress', 'emergencyName', 'emergencyRelationship', 'emergencyNumber']) data[name] = f[name].value.trim();
    return data;
  }
  if (n === 2) return { departmentId: state.answers.departmentId, programId: state.answers.programId };
  const f = $('step-3').elements;
  const type = $('step-3').querySelector('input[name="studentType"]:checked');
  return { yearLevel: Number(f.yearLevel.value) || null, studentType: type ? type.value : null };
}

/** Quick checks in the browser, so obvious gaps are shown at once. */
function quickCheck(n, data) {
  const missing = {};
  if (n === 1) {
    const required = { firstName: 'First name', lastName: 'Last name', birthDate: 'Date of birth', gender: 'Gender',
      contactNumber: 'Contact number', email: 'Email address', homeAddress: 'Home address',
      emergencyName: 'Emergency contact name', emergencyRelationship: 'Relationship', emergencyNumber: 'Emergency contact number' };
    for (const [key, label] of Object.entries(required)) if (!data[key]) missing[key] = `${label} is required.`;
    if (data.email && !$('email').validity.valid) missing.email = 'Enter a valid email address.';
  }
  if (n === 2) {
    if (!data.departmentId) missing.departmentId = 'Choose a department.';
    else if (!data.programId) missing.programId = 'Choose a program.';
  }
  if (n === 3) {
    if (!data.yearLevel) missing.yearLevel = 'Choose your year level.';
    if (!data.studentType) missing.studentType = 'Choose your student type.';
  }
  return missing;
}

/** Saves step 1–3. Returns true when saved. */
async function saveStep(n) {
  const form = $(`step-${n}`);
  clearFieldErrors(form);
  const data = collect(n);
  const missing = quickCheck(n, data);
  if (Object.keys(missing).length) {
    const first = showFieldErrors(form, missing);
    (first || form.querySelector('[aria-invalid], input, button')).focus?.();
    return false;
  }
  try {
    await api.put(`/api/student/application/steps/${n}`, data);
    Object.assign(state.answers, data);
    await load(); // fresh status, current step and documents
    return true;
  } catch (error) {
    const first = error.details ? showFieldErrors(form, error.details) : null;
    if (first) first.focus();
    else await showDialog({ title: 'That didn’t save.', message: error.message, confirmText: 'Close' });
    return false;
  }
}

// =================== step 4: requirements ===================
let uploadTarget = null; // the requirement a file is being chosen for

function documentFor(requirementId) {
  return state.documents.find((d) => d.requirementId === requirementId);
}
/** Same rule as the server: by student type (new, transferee, continuing). */
function isRequired(r) {
  const type = state.answers.studentType;
  if (r.rule === 'required') return true;
  if (r.rule === 'new_students') return type === 'new' || type === 'transferee';
  if (r.rule === 'freshman') return type === 'new';
  if (r.rule === 'transferee') return type === 'transferee';
  return false;
}

function fillStep4() {
  $('upload-rules').textContent =
    `Upload clear, readable copies. PDF only · Up to ${state.maxUploadMb} MB per file. Have a photo? Save it as a PDF first (your phone’s scanner app, or Print → Save as PDF).`;
  const list = $('document-list');
  list.replaceChildren();
  for (const r of state.requirements) {
    const doc = documentFor(r.id);
    const required = isRequired(r);
        // Documents that don't apply to this student are not shown (unless a file
    // was already uploaded). "Other" stays: the registrar may ask for it.
    if (!required && !doc && r.rule !== 'on_request') continue;
    const row = el('div', `enroll-doc${!required && !doc ? ' is-optional' : ''}`);

    const info = el('div');
    if (required || doc) {
      info.append(el('p', 'enroll-doc-name', `${r.name}${required ? ' *' : ''}`));
    } else {
      info.append(el('p', 'enroll-doc-name', `${r.name} · ${r.description || 'Optional'}`));
    }
    if (doc) {
      const file = el('p', 'enroll-doc-file');
      const link = el('a', '', doc.originalName);
      link.href = `/api/student/application/documents/${doc.id}/file`;
      link.target = '_blank';
      link.rel = 'noopener';
      file.append(link, document.createTextNode(` · ${formatSize(doc.sizeBytes)}`));
      info.append(file);
      if (doc.status === 'needs_resubmission' && doc.remarks) info.append(el('p', 'enroll-doc-remarks', `Registrar: ${doc.remarks}`));
    }

    const status = doc ? doc.status : 'missing';
    const label = {
      missing: required ? 'Not uploaded' : '',
      pending_verification: '✓ Uploaded',
      verified: '✓ Verified',
      needs_resubmission: 'Needs a new file',
    }[status];
    const stateTag = el('span', 'enroll-doc-state', label);
    stateTag.dataset.status = status;

    const button = el('button', 'btn btn-secondary', doc ? 'Replace' : required ? 'Upload' : 'Upload optional');
    button.type = 'button';
    button.disabled = !state.editable || status === 'verified';
    button.setAttribute('aria-label', `${button.textContent}: ${r.name}`);
    button.addEventListener('click', () => {
      uploadTarget = { requirement: r, button };
      $('file-picker').value = '';
      $('file-picker').click();
    });

    row.append(info, stateTag, button);
    list.append(row);
  }
}

async function onFileChosen() {
  const file = $('file-picker').files[0];
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    await showDialog({
      title: 'Please choose a PDF file.',
      message: `“${file.name}” is not a PDF. Requirements are accepted as PDF only. If you have a photo of your document, save it as a PDF first (your phone’s scanner app, or Print → Save as PDF).`,
      confirmText: 'Choose another',
    });
    return;
  }
  if (!file || !uploadTarget) return;
  const { requirement, button } = uploadTarget;
  if (file.size > state.maxUploadMb * 1024 * 1024) {
    await showDialog({ title: 'That file is too large.', message: `The limit is ${state.maxUploadMb} MB per file.`, confirmText: 'Choose another' });
    return;
  }
  setBusy(button, true, 'Uploading...');
  try {
    await api.upload(`/api/student/application/documents/${requirement.id}`, file);
    await load();
    fillStep4();
  } catch (error) {
    setBusy(button, false);
    await showDialog({ title: `${requirement.name} was not uploaded.`, message: error.message, confirmText: 'Close' });
  }
}

// =================== step 5: review & submit ===================
function factList(pairs) {
  const dl = el('dl', 'enroll-facts');
  for (const [term, value] of pairs) {
    const wrap = el('div');
    wrap.append(el('dt', '', term), el('dd', '', value || '—'));
    dl.append(wrap);
  }
  return dl;
}

function section(title, ...children) {
  const s = el('section', 'enroll-review-section');
  s.append(el('h3', 'enroll-subtitle', title), ...children);
  return s;
}

/** The same checks the server makes before accepting a submission. */
function missingItems() {
  const a = state.answers;
  const out = [];
  if (!a.firstName || !a.lastName || !a.birthDate || !a.gender || !a.contactNumber || !a.email || !a.homeAddress
    || !a.emergencyName || !a.emergencyRelationship || !a.emergencyNumber) out.push('Personal information (step 1) is incomplete.');
  if (!a.departmentId || !a.programId) out.push('Choose a department and program (step 2).');
  if (!a.yearLevel || !a.studentType) out.push('Choose your year level and student type (step 3).');
   if (state.irregular) {
    const choices = state.classChoices || { classes: [], problems: [] };
    if (!choices.classes.length) out.push('Choose your classes (step 3).');
    choices.problems.forEach((p) => out.push(`${p} Change your classes (step 3).`));
  } 
  for (const r of state.requirements) {
    const doc = documentFor(r.id);
    if (isRequired(r) && !doc) out.push(`Upload your ${r.name} (step 4).`);
    if (doc && doc.status === 'needs_resubmission') out.push(`Upload a corrected ${r.name} (step 4).`);
  }
  return out;
}

function fillStep5(readOnly) {
  const a = state.answers;
  const dept = state.departments.find((d) => d.id === a.departmentId);
  const program = dept && dept.programs.find((p) => p.id === a.programId);
  const admitted = state.admittedProgram;
  const fullName = [a.firstName, a.middleName, a.lastName].filter(Boolean).join(' ');

  const required = state.requirements.filter(isRequired);
  const uploaded = required.filter((r) => documentFor(r.id));
  const checks = el('p', 'enroll-doc-checks');
  for (const r of state.requirements) {
    const doc = documentFor(r.id);
    if (doc) checks.append(el('span', '', `✓ ${r.name}`));
  }

  $('review').replaceChildren(
    section('Personal information', factList([
      ['Full name', fullName],
      ['Birth / gender', a.birthDate ? `${formatDate(a.birthDate)} · ${a.gender}` : ''],
      ['Email / mobile', `${a.email}\n${a.contactNumber}`],
      ['Address / emergency contact', `${a.homeAddress}\n${a.emergencyName} (${a.emergencyRelationship}) · ${a.emergencyNumber}`],
    ])),
    section('Department and program', factList([
      ['Selected department', admitted ? `${admitted.departmentCode} · ${admitted.departmentName}` : dept ? `${dept.code} · ${dept.name}` : ''],
      ['Selected program', admitted ? `${admitted.name} (from your admission)` : program ? program.name : ''],
    ])),
    section('Academic information', el('p', 'dash-muted',
      state.term ? `${state.term.academicYear.replace('-', '–')} · ${state.term.semesterLabel} · ${YEAR[a.yearLevel] || '—'} · ${TYPE[a.studentType] || '—'}` : '')),
    section(`Documents · ${uploaded.length} of ${required.length} required files uploaded`, checks)
  );
    if (state.irregular) {
    const chosen = el('div');
    renderChosenClasses(chosen, state.classChoices, { emptyText: 'No classes chosen yet.' });
    $('review').append(section('Chosen classes', chosen));
  }

  const missing = readOnly ? [] : missingItems();
  const box = $('missing');
  box.hidden = !missing.length;
  box.replaceChildren();
  if (missing.length) {
    box.append(el('p', '', 'Before you can submit:'));
    const ul = el('ul');
    missing.forEach((m) => ul.append(el('li', '', m)));
    box.append(ul);
  }
  $('confirmed').checked = a.confirmed;
  $('confirm-row').hidden = readOnly;
  $('edit-info').hidden = readOnly;
    clearFieldErrors($('step-5'));
  setReviewHeading(readOnly);
}

/**
 * The review's heading: "One final look before you submit." while filling in,
 * "Your submitted application" (with when and the reference) once it is sent,
 * and "Your saved answers" for a draft that can't be changed right now.
 */
function setReviewHeading(readOnly) {
  const panel = $('step-5');
  const heading = panel.querySelector('.enroll-title');
  let meta = panel.querySelector('.enroll-review-meta');
  if (!meta) {
    meta = el('p', 'dash-muted enroll-review-meta');
    panel.querySelector('.enroll-review-head').after(meta);
  }
  const app = state.application;
  const sent = readOnly && app && app.status !== 'draft';
  if (sent) {
    heading.textContent = 'Your submitted application';
    meta.textContent = [app.submittedAt ? `Submitted ${formatDateTime(app.submittedAt)}` : '', app.referenceNo]
      .filter(Boolean).join(' · ');
  } else if (readOnly) {
    heading.textContent = 'Your saved answers';
    meta.textContent = 'Not submitted yet.';
  } else {
    heading.textContent = 'One final look before you submit.';
    meta.textContent = '';
  }
  meta.hidden = !meta.textContent;
}

async function submit(button) {
  const form = $('step-5');
  clearFieldErrors(form);
  if (missingItems().length) {
    $('missing').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!$('confirmed').checked) {
    showFieldErrors(form, { confirmed: 'Tick the box to confirm.' }).focus();
    return;
  }
  setBusy(button, true, 'Submitting...');
  try {
    const result = await api.post('/api/student/application/submit', { confirmed: true });
    showDone(result);
  } catch (error) {
    const items = error.details && error.details.items;
    if (items) {
      await load();
      showStep(5);
    } else {
      await showDialog({ title: 'Your application was not submitted.', message: error.message, confirmText: 'Close' });
    }
  } finally {
    setBusy(button, false);
  }
}

function showDone(result) {
  document.querySelectorAll('[data-step-panel]').forEach((p) => { p.hidden = true; });
  $('stepper').hidden = true;
  $('actions').hidden = true;
  $('enroll-notice').hidden = true;
  $('status-panel').hidden = true;
  $('enroll-subtitle').textContent = 'Your next chapter is on its way.';
  $('done-title').textContent = result.firstTime ? 'Your application has been submitted.' : 'Your corrections have been submitted.';
  $('done-thanks').textContent = `Thank you, ${state.answers.firstName}. The registrar will review your information and requirements.`;
  $('done-reference').textContent = result.referenceNo;
  $('done-time').textContent = `Submitted ${formatDateTime(result.submittedAt)}`;
  $('done-panel').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// =================== buttons ===================
async function onNext() {
  const button = $('next-button');
  if (step === 5) return submit(button);
  if (step === 4) return showStep(5);
  setBusy(button, true, 'Saving...');
  const saved = await saveStep(step);
  setBusy(button, false);
  if (saved) showStep(step + 1);
}

async function onBack() {
  if (step === 1) {
    // "Save and exit": keep what was typed, then go to the dashboard.
    const button = $('back-button');
    setBusy(button, true, 'Saving...');
    const saved = await saveStep(1);
    setBusy(button, false);
    if (saved) window.location.assign('/pages/student/dashboard.html');
    return;
  }
  showStep(step - 1);
}

// =================== start ===================
async function main() {
  await initPortal({ role: 'student', active: 'enrollment' });
  try {
    await load();
  } catch (error) {
    await showDialog({ title: 'Your application could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  $('next-button').addEventListener('click', onNext);
  $('back-button').addEventListener('click', onBack);
  $('edit-info').addEventListener('click', () => showStep(1));
  $('file-picker').addEventListener('change', onFileChosen);
    $('choose-classes').addEventListener('click', openPicker);
  // Stop Enter in a text box from reloading the page; use the buttons instead.
  document.querySelectorAll('form[data-step-panel]').forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault();
    onNext();
  }));
  $('actions').hidden = false;
  render();
}

main();