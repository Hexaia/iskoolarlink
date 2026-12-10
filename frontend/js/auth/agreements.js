// frontend/js/auth/agreements.js
// Shown after EVERY sign-in when the person's role has a current User
// Agreement and Data Privacy Notice (and when a new version is published).
// A document accepted before says "please confirm again". Each one has its own
// checkbox; "Agree and Continue" records the acceptance on the server.
// The text is the school's, shown exactly as published (plain text).

import { api, ApiError } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
const form = $('agreements-form');
const acceptButton = $('accept-button');
let documents = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const formatDate = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric',
});

function show(state) {
  $('state-loading').hidden = state !== 'loading';
  form.hidden = state !== 'form';
  $('state-error').hidden = state !== 'error';
}

/** Plain text -> paragraphs (blank line = new paragraph; line breaks kept). */
function textBlock(text) {
  const box = el('div', 'agreement-text');
  box.tabIndex = 0; // scrollable with the keyboard
  for (const part of String(text).split(/\n\s*\n/)) {
    if (part.trim()) box.append(el('p', '', part.trim()));
  }
  return box;
}

function updateButton() {
  const boxes = [...form.querySelectorAll('input[name="accept"]')];
  acceptButton.disabled = !boxes.length || boxes.some((b) => !b.checked);
}

function render() {
  const list = $('documents');
  list.replaceChildren();
  documents.forEach((doc, index) => {
    const section = el('section', 'agreement');
    const headingId = `agreement-${doc.id}`;
    section.setAttribute('aria-labelledby', headingId);

    const heading = el('h2', 'agreement-title', doc.title);
    heading.id = headingId;
    const meta = el('p', 'agreement-meta',
      `${doc.label} · Version ${doc.versionLabel} · Effective ${formatDate(doc.effectiveDate)}`);
    const text = textBlock(doc.body);
    text.setAttribute('role', 'region');
    text.setAttribute('aria-label', `${doc.label} text`);

    const label = el('label', 'checkbox agreement-check');
    const box = el('input');
    box.type = 'checkbox';
    box.name = 'accept';
    box.value = String(doc.id);
    box.addEventListener('change', updateButton);
    label.append(box, document.createTextNode(doc.docType === 'privacy_notice'
      ? ` I have read and understood the ${doc.label} (version ${doc.versionLabel}).`
      : ` I have read and agree to the ${doc.label} (version ${doc.versionLabel}).`));

    section.append(heading, meta, text, label);
    if (index < documents.length - 1) section.classList.add('has-divider');
    list.append(section);
  });
  updateButton();
}

async function load() {
  show('loading');
  try {
    const data = await api.get('/api/agreements/pending');
    documents = data.documents;
    if (!documents.length) {
      // Nothing to accept: carry on (the recovery page forwards to the dashboard).
      window.location.replace('/pages/auth/recovery-codes.html');
      return;
    }
    const again = documents.every((d) => d.alreadyAccepted);
    $('agreements-lead').textContent = again
      ? `Hello ${data.user.displayName}. You accepted this before. Please review and confirm it again to continue.`
      : `Hello ${data.user.displayName}. Please read the `
        + `${documents.length === 1 ? 'document' : 'documents'} below. You can continue once you have accepted `
        + `${documents.length === 1 ? 'it' : 'each one'}.`;
    render();
    show('form');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      window.location.replace('/pages/auth/sign-in.html?expired=1');
      return;
    }
    $('error-message').textContent = error.message;
    show('error');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  $('agreements-error').textContent = '';
  const ids = [...form.querySelectorAll('input[name="accept"]:checked')].map((b) => Number(b.value));
  if (ids.length !== documents.length) {
    $('agreements-error').textContent = 'Tick each document to accept it.';
    return;
  }
  setBusy(acceptButton, true, 'Saving...');
  try {
    const data = await api.post('/api/agreements/accept', { documentIds: ids });
    window.location.replace(data.redirectTo);
  } catch (error) {
    setBusy(acceptButton, false);
    if (error instanceof ApiError && error.status === 409) {
      await showDialog({ title: 'The documents were updated.', message: error.message, confirmText: 'Reload' });
      load();
      return;
    }
    $('agreements-error').textContent = error.message;
  }
});

$('decline-button').addEventListener('click', async () => {
  const yes = await showDialog({
    title: 'Decline and sign out?',
    message: 'You need to accept these documents to use IskoolarLink. If you have questions about them, contact the registrar.',
    confirmText: 'Sign out',
    cancelText: 'Go back',
  });
  if (!yes) return;
  try { await api.post('/api/auth/logout', {}); } catch { /* signing out anyway */ }
  window.location.replace('/pages/auth/sign-in.html?declined=1');
});

$('retry-button').addEventListener('click', load);
document.querySelectorAll('[data-year]').forEach((n) => { n.textContent = String(new Date().getFullYear()); });
load();