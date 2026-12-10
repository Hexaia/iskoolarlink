// frontend/js/student/documents.js
// My documents (S04): one card per requirement with its current file,
// verification status and the registrar's remarks. Uploads use the same
// server rules as the enrollment form: allowed only while the application
// is a draft or was returned for compliance, and never for a verified file.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const STATE = {
  verified: 'Verified',
  pending_verification: 'Pending Verification',
  needs_resubmission: 'Needs Resubmission',
  missing: 'Not submitted',
  not_required: 'Not Required',
};
const MANILA = { timeZone: 'Asia/Manila' };

let data = null; // GET /api/student/application

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
const formatDay = (iso) => new Date(iso).toLocaleDateString('en-PH', { ...MANILA, month: 'long', day: 'numeric' });

/** Same rule as the server: by student type (new, transferee, continuing). */
function isRequired(requirement) {
  const type = data.answers.studentType;
  if (requirement.rule === 'required') return true;
  if (requirement.rule === 'new_students') return type === 'new' || type === 'transferee';
  if (requirement.rule === 'freshman') return type === 'new';
  if (requirement.rule === 'transferee') return type === 'transferee';
  return false;
}
const documentFor = (requirementId) => data.documents.find((d) => d.requirementId === requirementId) || null;
const canUpload = (doc) => data.editable && (!doc || doc.status !== 'verified');

// ---------------- rendering ----------------
function renderSummary() {
  const required = data.requirements.filter(isRequired);
  const submitted = required.filter((r) => documentFor(r.id));
  const title = document.getElementById('summary-title');
  const bar = document.getElementById('progress');
  title.textContent = `${submitted.length} of ${required.length} required documents submitted`;
  document.getElementById('summary-text').textContent =
    `The registrar will review each document. Accepted format: PDF only · Maximum ${data.maxUploadMb} MB per file.`;
  bar.setAttribute('aria-valuemax', String(required.length));
  bar.setAttribute('aria-valuenow', String(submitted.length));
  document.getElementById('progress-bar').style.width =
    `${required.length ? Math.round((submitted.length / required.length) * 100) : 0}%`;

  // What the student can do right now, in one sentence.
  const note = document.getElementById('docs-note');
  const status = data.application ? data.application.status : null;
  note.replaceChildren();
  let text = '';
  let link = false;
  if (!data.window.open && (!status || status === 'draft')) text = data.window.message;
  else if (!status || status === 'draft') { text = 'After uploading, finish and submit your application on the '; link = true; }
  else if (status === 'for_compliance') text = 'The registrar asked for corrections. Upload the new files, then press Resubmit now below.';
  else if (status === 'pending' || status === 'under_review') text = 'Your application is being reviewed. Uploads reopen if the registrar asks for corrections.';
  else if (status === 'approved') text = 'Your application was approved. Your documents are kept on file.';
  else if (status === 'rejected') text = 'Your application was not approved. Contact the registrar if you have questions.';
  note.hidden = !text;
  note.append(document.createTextNode(text));
  if (link) {
    const a = el('a', '', 'Enrollment page');
    a.href = '/pages/student/enrollment.html';
    note.append(a, document.createTextNode('.'));
  }
  document.getElementById('upload-button').hidden = !data.editable;
  renderResubmit(status);
}

// ---------------- resubmit (For Compliance) ----------------
// Uploading a corrected file is not enough: the application stays
// "For Compliance" until the student resubmits it. This box says so and
// lets them resubmit right here.
function renderResubmit(status) {
  const box = document.getElementById('resubmit-box');
  box.replaceChildren();
  box.hidden = status !== 'for_compliance';
  if (box.hidden) return;

  box.append(el('h3', 'resubmit-title', 'Corrections requested by the registrar'));
  if (data.application.complianceNotes) box.append(el('p', 'resubmit-notes', data.application.complianceNotes));

  const red = data.requirements.filter((r) => {
    const doc = documentFor(r.id);
    return doc && doc.status === 'needs_resubmission';
  });
  if (red.length) {
    box.append(el('p', 'resubmit-hint',
      `First upload a new file for: ${red.map((r) => r.name).join(', ')}. Then resubmit your application.`));
  } else {
    box.append(el('p', 'resubmit-hint',
      'When everything is corrected, resubmit your application so the registrar can review it again.'));
  }
  const button = el('button', 'btn btn-primary', 'Resubmit now');
  button.type = 'button';
  button.disabled = red.length > 0 || !data.editable;
  button.addEventListener('click', () => resubmit(button));
  box.append(button);
}

async function resubmit(button) {
  const yes = await showDialog({
    title: 'Resubmit your application?',
    message: 'By resubmitting, you confirm your information is complete and accurate. '
      + 'If the registrar asked you to correct other details, fix them on the Enrollment page first.',
    confirmText: 'Resubmit',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  setBusy(button, true, 'Resubmitting...');
  try {
    const result = await api.post('/api/student/application/submit', { confirmed: true });
    await showDialog({
      title: 'Your corrections have been submitted.',
      message: `Reference number: ${result.referenceNo}. The registrar will review your application again.`,
      confirmText: 'Close',
    });
    await load();
  } catch (error) {
    const items = (error.details && error.details.items) || [];
    await showDialog({
      title: 'Your application was not resubmitted.',
      message: items.length ? 'Finish these first:' : error.message,
      errors: items,
      confirmText: 'Close',
    });
  } finally {
    setBusy(button, false);
  }
}

function remarksFor(requirement, doc, required) {
  if (doc && doc.remarks) return `Registrar remarks: ${doc.remarks}`;
  if (doc && doc.status === 'pending_verification') return `Registrar remarks: Uploaded ${formatDay(doc.uploadedAt)}. Awaiting review.`;
  if (doc && doc.status === 'verified') return 'Registrar remarks: Your document is complete and readable.';
  if (required) return 'Not uploaded yet.';
  if (requirement.rule === 'freshman') return 'Registrar remarks: Only required for incoming freshmen.';
  if (requirement.rule === 'new_students') return 'Registrar remarks: Only required for new students and transferees.';
  return 'Registrar remarks: The registrar will notify you if needed.';
}

function renderList() {
  const list = document.getElementById('docs-list');
  list.replaceChildren();
  for (const r of data.requirements) {
    const doc = documentFor(r.id);
    const required = isRequired(r);
    // Documents that don't apply to this student are not shown (unless a file
    // was already uploaded). "Other" stays: the registrar may ask for it.
    if (!required && !doc && r.rule !== 'on_request') continue;
    let status = 'not_required';
    if (doc) status = doc.status;
    else if (required) status = 'missing';

    const card = el('section', 'card doc-card');
    card.setAttribute('aria-label', r.name);
    const info = el('div');
    info.append(el('h2', 'doc-name', r.name));
    if (doc) info.append(el('p', 'doc-file', `${doc.originalName} · ${formatSize(doc.sizeBytes)}`));
    else if (required) info.append(el('p', 'doc-file', r.description || 'Required'));
    else info.append(el('p', 'doc-file', r.rule === 'on_request' ? 'No additional documents requested' : 'Not applicable to you'));
    info.append(el('p', `doc-remarks${status === 'needs_resubmission' ? ' is-alert' : ''}`, remarksFor(r, doc, required)));

    const side = el('div', 'doc-side');
    const state = el('span', 'doc-state', STATE[status]);
    state.dataset.status = status;
    side.append(state);
    if (doc) {
      const view = el('a', 'btn btn-secondary', 'View document');
      view.href = `/api/student/application/documents/${doc.id}/file`;
      view.target = '_blank';
      view.rel = 'noopener';
      side.append(view);
    }
    if (canUpload(doc)) {
      const label = doc ? 'Replace file' : (required ? 'Upload' : 'Upload optional');
      const button = el('button', doc ? 'btn btn-secondary' : (required ? 'btn btn-primary' : 'btn btn-secondary'), label);
      button.type = 'button';
      button.addEventListener('click', () => openUpload(r.id));
      side.append(button);
    }
    card.append(info, side);
    list.append(card);
  }
}

async function load() {
  data = await api.get('/api/student/application');
  renderSummary();
  renderList();
}

// ---------------- upload ----------------
const uploadDialog = document.getElementById('upload-dialog');
const uploadForm = document.getElementById('upload-form');

function openUpload(requirementId = '') {
  clearFieldErrors(uploadForm);
  uploadForm.reset();
  const select = uploadForm.elements.requirementId;
  select.replaceChildren(new Option('Choose a requirement', ''));
  for (const r of data.requirements) {
    if (canUpload(documentFor(r.id))) select.append(new Option(r.name, r.id));
  }
  select.value = String(requirementId);
  document.getElementById('upload-rules').textContent =
    `PDF only · Maximum ${data.maxUploadMb} MB. A new file replaces the current one for that requirement. Have a photo? Save it as a PDF first (your phone’s scanner app, or Print → Save as PDF).`;
  openStaticDialog(uploadDialog);
  (requirementId ? uploadForm.elements.file : select).focus();
}

document.getElementById('upload-button').addEventListener('click', () => openUpload());

uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(uploadForm);
  const requirementId = uploadForm.elements.requirementId.value;
  const file = uploadForm.elements.file.files[0];
  const problems = {};
  if (!requirementId) problems.requirementId = 'Choose which requirement this file is for.';
  if (!file) problems.file = 'Choose a file.';
  else if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) problems.file = 'Only PDF files are accepted. Save a photo as a PDF first.';
  else if (file.size > data.maxUploadMb * 1024 * 1024) problems.file = `The file is larger than ${data.maxUploadMb} MB.`;
  if (Object.keys(problems).length) {
    showFieldErrors(uploadForm, problems).focus();
    return;
  }
  const button = document.getElementById('upload-submit');
  setBusy(button, true, 'Uploading...');
  try {
    await api.upload(`/api/student/application/documents/${requirementId}`, file);
    uploadDialog.close();
    await load();
    const name = data.requirements.find((r) => String(r.id) === requirementId).name;
    await showDialog({
      title: `${name} uploaded.`,
      message: data.application && data.application.status === 'for_compliance'
        ? 'Remember to press Resubmit now on this page so the registrar sees the new file.'
        : 'The registrar will review it after you submit your application on the Enrollment page.',
      confirmText: 'Done',
    });
  } catch (error) {
    showFieldErrors(uploadForm, { file: error.message });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'student', active: 'documents' });
  try {
    await load();
  } catch (error) {
    document.getElementById('summary-title').textContent = 'Your documents could not load';
    await showDialog({ title: 'Your documents could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();