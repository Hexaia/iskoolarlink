// frontend/js/admin/document-review.js
// The "Document review" dialog (DOCREVIEW), shared by the Review
// application page and the Document verification page.
//   - shows the student's actual file (PDF or image) with an
//     "Open in a new tab" link
//   - Verify: needs all three checks from the A05 checklist
//   - Request resubmission: needs remarks, which the student will see
//
//   import { openDocumentReview } from '/js/admin/document-review.js';
//   openDocumentReview(doc, { subtitle, canReview, onDone })
//     doc = { id, requirementName, mimeType, originalName, status, remarks }

import { api } from '/js/core/api.js';
import { openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';

const STATUS_TEXT = {
  pending_verification: 'Pending verification',
  verified: 'Verified',
  needs_resubmission: 'Needs resubmission',
};

let dialog = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function checkbox(name, label) {
  const wrap = el('label', 'checkbox');
  const box = el('input');
  box.type = 'checkbox';
  box.name = name;
  wrap.append(box, document.createTextNode(label));
  return wrap;
}

/** Builds (once) and returns the dialog's parts. */
function ensureDialog() {
  if (dialog) return dialog;
  dialog = el('dialog', 'dialog dialog-doc');
  dialog.setAttribute('aria-labelledby', 'doc-review-title');
  dialog.innerHTML = `
    <div class="dialog-header">
      <h2 class="dialog-title" id="doc-review-title">Document review</h2>
      <button type="button" class="dialog-close" data-dialog-close aria-label="Close">×</button>
    </div>
    <form class="dialog-body" id="doc-review-form" novalidate>
      <p class="dialog-text" id="doc-review-meta"></p>
      <div class="doc-preview" id="doc-preview"></div>
      <p class="doc-open"><a id="doc-open-link" target="_blank" rel="noopener">Open the file in a new tab ↗</a></p>
      <div id="doc-review-controls">
        <div class="doc-checks" id="doc-checks"></div>
        <div class="field">
          <label class="label" for="doc-remarks">Remarks for the student <span class="optional">(required to request a new file)</span></label>
          <textarea class="input textarea" id="doc-remarks" name="remarks" rows="2" maxlength="500"
                    placeholder="e.g. Please upload a complete copy including all pages."></textarea>
        </div>
        <p class="field-error" id="doc-review-error" role="alert"></p>
      </div>
      <h3 class="manage-subtitle">History</h3>
      <ul class="doc-history" id="doc-review-history"></ul>
    </form>
    <div class="dialog-actions" id="doc-review-actions">
      <button type="button" class="btn btn-secondary" id="doc-resubmit">Request resubmission</button>
      <button type="button" class="btn btn-primary" id="doc-verify">Verify requirement</button>
    </div>`;
  // The checklist is added with textContent-safe helpers.
  dialog.querySelector('#doc-checks').append(
    checkbox('nameMatches', 'Student name matches'),
    checkbox('completeReadable', 'Complete and readable'),
    checkbox('authorizedIssuer', 'Issued by an authorized institution')
  );
  document.body.append(dialog);
  return dialog;
}

/**
 * Opens the dialog for one document.
 * @param doc       the document row from the API
 * @param options   { subtitle, canReview, onDone }
 */
export function openDocumentReview(doc, { subtitle = '', canReview = true, onDone } = {}) {
  ensureDialog();
  const form = dialog.querySelector('#doc-review-form');
  form.reset();
  const error = dialog.querySelector('#doc-review-error');
  error.textContent = '';

  dialog.querySelector('#doc-review-title').textContent = doc.requirementName;
  dialog.querySelector('#doc-review-meta').textContent =
    `${subtitle}${subtitle ? ' · ' : ''}${doc.originalName} · ${STATUS_TEXT[doc.status] || doc.status}`
    + `${doc.remarks && doc.status === 'needs_resubmission' ? ` · Last remark: ${doc.remarks}` : ''}`;

  // The file itself: PDFs in a frame, images as a picture.
  const url = `/api/admin/documents/${doc.id}/file`;
  const preview = dialog.querySelector('#doc-preview');
  preview.replaceChildren();
  if (doc.mimeType === 'application/pdf') {
    const frame = el('iframe');
    frame.src = url;
    frame.title = `${doc.requirementName} (PDF)`;
    preview.append(frame);
  } else {
    const img = el('img');
    img.src = url;
    img.alt = doc.requirementName;
    preview.append(img);
  }
  dialog.querySelector('#doc-open-link').href = url;

  // Only files of applications that are pending or under review can be decided.
  const reviewable = canReview && doc.status !== 'verified';
  dialog.querySelector('#doc-review-controls').hidden = !reviewable;
  dialog.querySelector('#doc-review-actions').hidden = !reviewable;
  
  
  
  // Say WHY there are no buttons, instead of leaving the admin guessing.
  let wait = dialog.querySelector('#doc-review-wait');
  if (!wait) {
    wait = el('p', 'alert alert-info doc-review-wait');
    wait.id = 'doc-review-wait';
    wait.setAttribute('role', 'status');
    dialog.querySelector('#doc-review-controls').before(wait);
  }
  wait.hidden = canReview || doc.status === 'verified';
  wait.textContent = 'Waiting for the student to resubmit their application. '
    + 'You can verify or return this file after they resubmit.';

  const verify = dialog.querySelector('#doc-verify');
  const resubmit = dialog.querySelector('#doc-resubmit');
  verify.onclick = () => decide('verified', verify);
  resubmit.onclick = () => decide('needs_resubmission', resubmit);

  async function decide(decision, button) {
    error.textContent = '';
    const f = form.elements;
    const checks = {
      nameMatches: f.nameMatches.checked,
      completeReadable: f.completeReadable.checked,
      authorizedIssuer: f.authorizedIssuer.checked,
    };
    const remarks = f.remarks.value.trim();
    if (decision === 'verified' && !(checks.nameMatches && checks.completeReadable && checks.authorizedIssuer)) {
      error.textContent = 'Tick all three checks before verifying.';
      return;
    }
    if (decision === 'needs_resubmission' && remarks.length < 5) {
      error.textContent = 'Tell the student what to fix (at least 5 characters).';
      f.remarks.focus();
      return;
    }
    setBusy(button, true, 'Saving...');
    try {
      await api.post(`/api/admin/documents/${doc.id}/review`, { decision, remarks: remarks || null, checks });
      dialog.close();
      if (onDone) await onDone(decision);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      setBusy(button, false);
    }
  }

  loadHistory(doc);
  if (!dialog.open) openStaticDialog(dialog);
}

/** Every upload and decision for this requirement, newest first. */
async function loadHistory(doc) {
  const list = dialog.querySelector('#doc-review-history');
  list.replaceChildren(el('li', 'doc-history-empty', 'Loading…'));
  let history;
  try {
    ({ history } = await api.get(`/api/admin/documents/${doc.id}/history`));
  } catch {
    list.replaceChildren(el('li', 'doc-history-empty', 'The history could not load.'));
    return;
  }
  const when = (iso) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
  list.replaceChildren();
  if (!history.length) list.append(el('li', 'doc-history-empty', 'No history yet.'));
  for (const h of history) {
    const li = el('li', `doc-history-item is-${h.type}`);
    const what = {
      uploaded: `Student uploaded ${h.fileName}`,
      verified: `Verified by ${h.reviewer}`,
      needs_resubmission: `New file requested by ${h.reviewer}`,
    }[h.type];
    li.append(el('span', 'doc-history-what', what), el('span', 'doc-history-when', when(h.at)));
    if (h.type !== 'uploaded' && !h.isThisFile) li.append(el('span', 'doc-history-file', `Earlier file: ${h.fileName}`));
    if (h.remarks) li.append(el('span', 'doc-history-remarks', `“${h.remarks}”`));
    list.append(li);
  }
}