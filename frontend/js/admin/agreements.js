// frontend/js/admin/agreements.js
// Privacy & Agreements (administrator): the four documents (Privacy Notice
// and User Agreement, for students and for administrators), who has
// accepted the current version, older versions, and publishing a new one.
// The wording always comes from the school; nothing here writes policy text.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
let data = null;
let contactBefore = null; // the saved privacy contact as shown (for "Save these changes?")

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function button(className, text, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
const formatDate = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric',
});
const formatDateTime = (iso) => new Date(iso).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

// ---------------- the four document cards ----------------
function renderSlot(slot) {
  const card = el('article', 'card dash-card legal-card');
  card.append(el('p', 'legal-audience', slot.audienceLabel), el('h2', 'dash-card-title', slot.label));

  if (!slot.current) {
    card.classList.add('is-missing');
    card.append(el('p', 'legal-empty', 'Not yet published. The text must be supplied or approved by the school.'));
  } else {
    const c = slot.current;
    card.append(el('p', 'legal-doc-title', c.title));
    const facts = el('dl', 'legal-facts');
    const add = (k, v) => facts.append(el('dt', '', k), el('dd', '', v));
    add('Version', c.versionLabel);
    add('Effective', formatDate(c.effectiveDate));
    add('Approved by', c.approvalNote);
    add('Published', `${formatDateTime(c.publishedAt)}${c.publishedBy ? ` by ${c.publishedBy}` : ''}`);
    add('Accepted', `${c.accepted} of ${c.activeUsers} active ${slot.audience === 'admin' ? 'administrators' : 'students'}`);
    card.append(facts);
    const bar = el('div', 'legal-progress');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', `${slot.label} acceptance`);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(c.activeUsers));
    bar.setAttribute('aria-valuenow', String(c.accepted));
    const fill = el('span');
    fill.style.width = `${c.activeUsers ? Math.round((c.accepted / c.activeUsers) * 100) : 0}%`;
    bar.append(fill);
    card.append(bar);
  }

  const actions = el('div', 'legal-actions');
  if (slot.current) actions.append(button('btn btn-secondary', 'View text', () => openView(slot.current.id)));
  actions.append(button(slot.current ? 'btn btn-secondary' : 'btn btn-primary',
    slot.current ? 'Publish new version' : 'Publish first version', () => openPublish(slot)));
  card.append(actions);

  if (slot.history.length) {
    const details = el('details', 'legal-history');
    details.append(el('summary', '', `Earlier versions (${slot.history.length})`));
    const list = el('ul');
    for (const h of slot.history) {
      const li = el('li');
      li.append(el('span', '', `${h.versionLabel} · effective ${formatDate(h.effectiveDate)}`),
        button('btn-link', 'View', () => openView(h.id)));
      list.append(li);
    }
    details.append(list);
    card.append(details);
  }
  return card;
}

function render() {
  $('slots').replaceChildren(...data.slots.map(renderSlot));
  const missing = $('missing');
  missing.hidden = !data.missing.length;
  missing.textContent = data.missing.length
    ? `Not yet published, to be supplied or approved by the school: ${data.missing.join('; ')}. `
      + 'Until then, people are not asked to accept them.'
    : '';
  $('privacy-contact').value = data.privacyContact || '';
  contactBefore = snapshotForm($('contact-form'));
}

async function load() {
  data = await api.get('/api/admin/agreements');
  render();
}

// ---------------- view ----------------
const viewDialog = $('view-dialog');
async function openView(id) {
  try {
    const { document: doc } = await api.get(`/api/agreements/documents/${id}`);
    $('view-title').textContent = doc.title;
    $('view-meta').textContent = `${doc.label} for ${doc.audience === 'admin' ? 'administrators' : 'students'} · `
      + `Version ${doc.versionLabel} · Effective ${formatDate(doc.effectiveDate)} · Approved by: ${doc.approvalNote}`;
    const text = $('view-text');
    text.replaceChildren(...String(doc.body).split(/\n\s*\n/).filter((p) => p.trim()).map((p) => el('p', '', p.trim())));
    openStaticDialog(viewDialog);
    text.scrollTop = 0;
  } catch (error) {
    await showDialog({ title: 'The document could not open.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- publish ----------------
const publishDialog = $('publish-dialog');
const publishForm = $('publish-form');

function openPublish(slot) {
  publishForm.reset();
  clearFieldErrors(publishForm);
  publishForm.elements.docType.value = slot.docType;
  publishForm.elements.audience.value = slot.audience;
  $('publish-title').textContent = `Publish ${slot.label} for ${slot.audienceLabel.toLowerCase()}`;
  $('publish-text').textContent = slot.current
    ? `The current version is ${slot.current.versionLabel}. The new version replaces it for everyone in this role.`
    : 'Paste the text supplied or approved by the school.';
  if (slot.current) publishForm.elements.title.value = slot.current.title;
  publishForm.elements.effectiveDate.value = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  openStaticDialog(publishDialog);
  publishForm.elements.title.focus();
}

publishForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(publishForm);
  const f = publishForm.elements;
  const values = {
    docType: f.docType.value,
    audience: f.audience.value,
    title: f.title.value.trim(),
    versionLabel: f.versionLabel.value.trim(),
    effectiveDate: f.effectiveDate.value,
    approvalNote: f.approvalNote.value.trim(),
    body: f.body.value,
  };
  const problems = {};
  if (values.title.length < 3) problems.title = 'Give a title of at least 3 characters.';
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(values.versionLabel)) problems.versionLabel = 'Use a short label such as 2026-1.';
  if (!values.effectiveDate) problems.effectiveDate = 'Choose the effective date.';
  if (values.approvalNote.length < 5) problems.approvalNote = 'Say who approved this version.';
  if (values.body.trim().length < 50) problems.body = 'Paste the full approved text (at least 50 characters).';
  if (Object.keys(problems).length) {
    showFieldErrors(publishForm, problems).focus();
    return;
  }
  const yes = await showDialog({
    title: `Publish version ${values.versionLabel}?`,
    message: 'It cannot be edited or deleted afterwards. Everyone in this role will be asked to accept it before they continue.',
    confirmText: 'Publish',
    cancelText: 'Go back',
  });
  if (!yes) return;

  const submit = $('publish-submit');
  setBusy(submit, true, 'Publishing...');
  try {
    await api.post('/api/admin/agreements', values);
    publishDialog.close();
    await load();
  } catch (error) {
    if (error.details) showFieldErrors(publishForm, error.details);
    else await showDialog({ title: 'The version was not published.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(submit, false);
  }
});

// ---------------- privacy contact ----------------
$('contact-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const status = $('contact-status');
    // Ask before replacing a contact that was already saved.
  if (data.privacyContact && !(await confirmChanges(form, contactBefore, { subject: 'Privacy contact' }))) return;
  const submit = $('contact-submit');
  setBusy(submit, true, 'Saving...');
  try {
    await api.put('/api/admin/agreements/contact', { privacyContact: $('privacy-contact').value });
    data.privacyContact = $('privacy-contact').value.trim();
    contactBefore = snapshotForm(form);
    status.textContent = 'Saved.';
    setTimeout(() => { status.textContent = ''; }, 3000);
  } catch (error) {
    if (error.details) showFieldErrors(form, error.details);
    else status.textContent = error.message;
  } finally {
    setBusy(submit, false);
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'settings' });
  try {
    await load();
  } catch (error) {
    await showDialog({ title: 'This page could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();