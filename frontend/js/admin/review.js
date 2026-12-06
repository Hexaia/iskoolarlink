// frontend/js/admin/review.js
// Review enrollment application (A12), opened as review.html?id=12.
//   - opening a "pending" application starts the review (under review)
//   - each requirement's "Preview →" opens the Document review dialog
//   - Return for compliance (COMPLIANCE), Reject (REJECT) and
//     Approve (APPROVE, or CHECKDOC when files are not all verified)

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { renderChosenClasses } from '/js/core/chosen-classes.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';
import { openDocumentReview } from '/js/admin/document-review.js';

const STATUS = {
  pending: 'Pending', under_review: 'Under Review', for_compliance: 'For Compliance',
  approved: 'Approved', rejected: 'Rejected',
};
const DOC_STATE = {
  pending_verification: 'Pending verification', verified: '✓ Verified', needs_resubmission: 'Needs resubmission',
};
const YEAR = ['', '1st year', '2nd year', '3rd year', '4th year', '5th year', '6th year'];
const TYPE = { new: 'New student', continuing: 'Continuing student', transferee: 'Transferee' };
const REVIEWABLE = ['pending', 'under_review'];

const applicationId = Number(new URLSearchParams(window.location.search).get('id'));
let data = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);
const dateTime = (iso) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'long', timeStyle: 'short' });
const shortDate = (iso) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function facts(target, pairs) {
  const dl = $(target);
  dl.replaceChildren();
  for (const [term, value, wide] of pairs) {
    const wrap = el('div', wide ? 'is-wide' : '');
    wrap.append(el('dt', '', term), el('dd', '', value || '—'));
    dl.append(wrap);
  }
}

async function load() {
  data = await api.get(`/api/admin/applications/${applicationId}`);
}

// ---------------- rendering ----------------
function render() {
  const { application: app, details: d, requirements, documents, history } = data;
  const fullName = [d.firstName, d.middleName, d.lastName].filter(Boolean).join(' ');
  document.title = `${app.referenceNo} – Review – IskoolarLink`;
  $('crumb-reference').textContent = app.referenceNo;
  $('student-name').textContent = fullName;
  $('student-meta').textContent = `${app.studentNumber || 'No student number yet'} · Submitted ${dateTime(app.submittedAt)}`;
  const status = $('review-status');
  status.textContent = STATUS[app.status] || app.status;
  status.dataset.status = app.status;

  // Note under the header: corrections asked, reason for rejection, ...
  const note = $('review-note');
  note.hidden = true;
  note.className = 'alert';
  if (app.status === 'for_compliance') {
    note.hidden = false;
    note.classList.add('alert-info');
        note.textContent = `Waiting for the student to resubmit. Documents and the decision unlock after they do. Corrections asked: ${app.complianceNotes}`;
  } else if (app.status === 'rejected') {
    note.hidden = false;
    note.classList.add('alert-error');
    note.textContent = `Rejected: ${app.decisionReason}`;
  } else if (app.status === 'approved') {
    note.hidden = false;f
    note.classList.add('alert-success');
    note.textContent = app.irregular
      ? 'Approved. The irregular student is enrolled in the chosen classes; no section is assigned.'
      : 'Approved. Assign a section in Class and Section Management (Sections → Assign).';
  } else if (!d.programOpen) {
    note.hidden = false;
    note.classList.add('alert-error');
    note.textContent = 'The selected program is now closed to enrollment. Return the application so the student can choose another.';
  }

  facts('academic-facts', [
    ['Department', d.departmentCode ? `${d.departmentCode} · ${d.departmentName}` : '', true],
    ['Program', d.programName, true],
    ['Academic year', app.academicYear.replace('-', '–')],
    ['Semester', app.semesterLabel],
    ['Year / type', `${YEAR[d.yearLevel] || '—'} · ${TYPE[d.studentType] || '—'}${app.irregular ? ' · Irregular' : ''}`],
  ]);

  // Irregular students: the classes they chose (revision 7B).
  $('classes-section').hidden = !app.irregular;
  if (app.irregular) renderChosenClasses($('chosen-classes'), data.classChoices, { emptyText: '' });
  facts('personal-facts', [
    ['Email / mobile', `${d.email} · ${d.contactNumber}`, true],
    ['Address', d.homeAddress, true],
    ['Date of birth / gender', `${new Date(`${d.birthDate}T00:00:00`).toLocaleDateString('en-PH', { dateStyle: 'long' })} · ${d.gender}`],
    ['Emergency contact', `${d.emergencyName} (${d.emergencyRelationship}) · ${d.emergencyNumber}`],
  ]);

  // Requirements
  const list = $('documents');
  list.replaceChildren();
  const canReview = REVIEWABLE.includes(app.status);
  for (const r of requirements) {
    const doc = documents.find((x) => x.requirementId === r.id);
    if (!doc) {
      const row = el('div', 'review-doc is-muted');
      row.append(el('span', 'review-doc-name',
        `${r.name} · ${r.required ? 'Not uploaded (required)' : r.rule === 'transferee' ? 'Not applicable' : 'No additional requirements'}`));
      list.append(row);
      continue;
    }
    const row = el('div', 'review-doc');
    const state = el('span', 'doc-state', DOC_STATE[doc.status]);
    state.dataset.status = doc.status;
    const preview = el('button', 'manage-link', 'Preview →');
    preview.type = 'button';
    preview.setAttribute('aria-label', `Preview ${r.name}`);
    preview.addEventListener('click', () => reviewDocument(doc, r));
    row.append(el('span', 'review-doc-name', r.name), state, preview);
    if (doc.status === 'needs_resubmission' && doc.remarks) row.append(el('p', 'review-remarks', `Asked: ${doc.remarks}`));
    list.append(row);
  }

  // Timeline: newest first.
  const timeline = $('timeline');
  timeline.replaceChildren();
  const label = {
    pending: 'Application submitted', under_review: 'Review in progress', for_compliance: 'Returned for compliance',
    approved: 'Application approved', rejected: 'Application rejected',
  };
  for (const h of history) {
    const li = el('li');
    const title = h.fromStatus === 'for_compliance' && h.toStatus === 'pending' ? 'Corrections submitted' : label[h.toStatus];
    li.append(el('p', 'timeline-title', title), el('p', 'timeline-meta', `${shortDate(h.changedAt)} · ${h.changedBy}`));
    if (h.remarks && ['for_compliance', 'rejected'].includes(h.toStatus)) li.append(el('p', 'timeline-remarks', h.remarks));
    timeline.append(li);
  }

  // Decision bar: only while a decision can still be made.
  $('decision-bar').hidden = !canReview;
  const classProblems = data.classChoices ? data.classChoices.problems : [];
  $('decision-hint').textContent = data.canApprove
    ? 'All required documents are verified.'
    : data.unverified.length
      ? `Complete document verification before approving (${data.unverified.length} left).`
      : classProblems.length
        ? 'The chosen classes have a problem (see above). Return the application so the student can change them.'
        : 'This application cannot be approved yet.';
}

// ---------------- documents ----------------
function reviewDocument(doc, requirement) {
  const { application: app, details: d } = data;
  openDocumentReview(
    { ...doc, requirementName: requirement.name },
    {
      subtitle: `${d.firstName} ${d.lastName} · ${app.referenceNo}`,
      canReview: REVIEWABLE.includes(app.status),
      onDone: async () => {
        await load();
        render();
      },
    }
  );
}

// ---------------- decisions ----------------
async function approve() {
  const { application: app, details: d } = data;
  if (!data.canApprove) {
    // CHECKDOC: "Review the documents first."
    const go = await showDialog({
      title: 'Review the documents first.',
      message: data.unverified.length
        ? `Verify all required documents before approving this enrollment application. Still to verify: ${data.unverified.join(', ')}.`
        : data.classChoices && data.classChoices.problems.length
          ? `The chosen classes can't be approved: ${data.classChoices.problems.join(' ')} Return the application so the student can change them.`
          : 'The selected program is closed. Return the application so the student can choose another program.',
      confirmText: data.unverified.length ? 'Review documents' : 'OK',
    });
    if (go && data.unverified.length) {
      const first = data.requirements.find((r) => r.name === data.unverified[0]);
      const doc = first && data.documents.find((x) => x.requirementId === first.id);
      if (doc) reviewDocument(doc, first);
    }
    return;
  }
  // APPROVE: "Approve this application?"
  const yes = await showDialog({
    title: 'Approve this application?',
    message: `Confirm that all required documents have been verified. ${d.firstName} will be notified of your decision. `
      + (app.studentNumber ? '' : 'A student number will be assigned automatically. ')
      + (app.irregular && data.classChoices
        ? `As an irregular student, they will be enrolled in their ${data.classChoices.classes.length} chosen classes right away. ` : '')   
      + `(${d.firstName} ${d.lastName} · ${app.referenceNo} · ${d.departmentCode} · ${app.academicYear.replace('-', '–')})`,
    confirmText: 'Confirm approval',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  const button = $('approve-button');
  setBusy(button, true, 'Approving...');
  try {
    const result = await api.post(`/api/admin/applications/${applicationId}/approve`);
    await load();
    render();
    if (result.studentNumber) {
      await showDialog({
        title: `Student number ${result.studentNumber} assigned.`,
        message: `${d.firstName} was emailed their new student number and now signs in with it.`,
        confirmText: 'Done',
      });
    }
  } catch (error) {
    await showDialog({ title: 'The application was not approved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
}

/** COMPLIANCE and REJECT both ask for a text. */
function askText({ title, text, label, submitText, danger, endpoint, field }) {
  const dialog = $('text-dialog');
  const form = $('text-form');
  form.reset();
  $('text-error').textContent = '';
  $('text-input').removeAttribute('aria-invalid');
  $('text-dialog-title').textContent = title;
  $('text-dialog-text').textContent = text;
  $('text-label').textContent = label;
  const submit = $('text-submit');
  submit.textContent = submitText;
  submit.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;

  form.onsubmit = async (event) => {
    event.preventDefault();
    const value = $('text-input').value.trim();
    if (value.length < 10) {
      $('text-error').textContent = 'Please write at least 10 characters so the student knows exactly what to do.';
      $('text-input').setAttribute('aria-invalid', 'true');
      $('text-input').focus();
      return;
    }
    setBusy(submit, true, 'Sending...');
    try {
      await api.post(`/api/admin/applications/${applicationId}/${endpoint}`, { [field]: value });
      dialog.close();
      await load();
      render();
    } catch (error) {
      $('text-error').textContent = (error.details && error.details[field]) || error.message;
    } finally {
      setBusy(submit, false);
    }
  };
  openStaticDialog(dialog);
  $('text-input').focus();
}

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'applications' });
  if (!applicationId) {
    window.location.replace('/pages/admin/applications.html');
    return;
  }
  try {
    await load();
    // Opening a pending application starts the review.
    if (data.application.status === 'pending') {
      await api.post(`/api/admin/applications/${applicationId}/start-review`);
      await load();
    }
  } catch (error) {
    await showDialog({ title: 'This application could not load.', message: error.message, confirmText: 'Back to applications' });
    window.location.assign('/pages/admin/applications.html');
    return;
  }
  render();

  $('approve-button').addEventListener('click', approve);
  $('return-button').addEventListener('click', () => askText({
    title: 'Return for compliance',
    text: 'Tell the student exactly what needs to be corrected.',
    label: 'Required corrections *',
    submitText: 'Send to student',
    endpoint: 'return',
    field: 'notes',
  }));
  $('reject-button').addEventListener('click', () => askText({
    title: 'Reject application',
    text: 'A clear reason is required and will be visible to the student.',
    label: 'Reason for rejection *',
    submitText: 'Confirm rejection',
    danger: true,
    endpoint: 'reject',
    field: 'reason',
  }));
}

main();x