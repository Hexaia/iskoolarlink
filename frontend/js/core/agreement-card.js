// frontend/js/core/agreements-card.js
// The "Privacy and agreements" card in Settings (admin and student):
// which version of the User Agreement and Data Privacy Notice this person
// accepted and when, a way to read it again, and the privacy contact.
// The page only needs <div id="agreements-card"></div> and this script.

import { api } from '/js/core/api.js';
import { openStaticDialog, showDialog } from '/js/core/dialog.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(className, text) {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
}

const formatDate = (ymd) => new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric',
});
const formatDateTime = (iso) => new Date(iso).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

// ---------------- the dialog that shows a document's full text ----------------
function buildDialog() {
  const dialog = el('dialog', 'dialog agreement-view-dialog');
  dialog.setAttribute('aria-labelledby', 'agreement-view-title');

  const header = el('div', 'dialog-header');
  const title = el('h2', 'dialog-title');
  title.id = 'agreement-view-title';
  const close = button('dialog-close', '×');
  close.dataset.dialogClose = '';
  close.setAttribute('aria-label', 'Close');
  header.append(title, close);

  const body = el('div', 'dialog-body');
  const meta = el('p', 'dash-muted agreement-view-meta');
  const text = el('div', 'agreement-view-text');
  text.tabIndex = 0; // scrollable with the keyboard
  body.append(meta, text);

  const actions = el('div', 'dialog-actions');
  const done = button('btn btn-primary', 'Close');
  done.dataset.dialogClose = '';
  actions.append(done);

  dialog.append(header, body, actions);
  document.body.append(dialog);
  return { dialog, title, meta, text };
}

// ---------------- the card ----------------
async function init() {
  const slot = document.getElementById('agreements-card');
  if (!slot) return;

  const card = el('section', 'card profile-card');
  card.setAttribute('aria-labelledby', 'agreements-card-title');
  const heading = el('h2', 'review-section-title', 'Privacy and agreements');
  heading.id = 'agreements-card-title';
  const content = el('div', 'agreements-card-body');
  content.append(el('p', 'dash-muted settings-lead', 'Loading…'));
  card.append(heading, content);
  slot.replaceWith(card);

  const d = buildDialog();

  async function openDocument(id) {
    try {
      const { document: doc } = await api.get(`/api/agreements/documents/${id}`);
      d.title.textContent = doc.title;
      d.meta.textContent = `${doc.label} · Version ${doc.versionLabel} · Effective ${formatDate(doc.effectiveDate)}`;
      d.text.textContent = doc.body;
      openStaticDialog(d.dialog);
      d.text.scrollTop = 0;
    } catch (error) {
      await showDialog({ title: 'The document could not be opened.', message: error.message, confirmText: 'Close' });
    }
  }

  try {
    const { accepted, current, privacyContact } = await api.get('/api/agreements/mine');
    content.replaceChildren();

    if (!current.length) {
      content.append(el('p', 'dash-muted settings-lead',
        'The school has not published a User Agreement and Data Privacy Notice for your account type yet.'));
    }

    // The current document(s) and when this person accepted them.
    for (const doc of current) {
      const record = accepted.find((a) => a.id === doc.id);
      const row = el('div', 'agreement-row');
      const info = el('div');
      info.append(el('p', 'agreement-row-title', `${doc.label} (version ${doc.versionLabel})`));
      info.append(el('p', 'dash-muted agreement-row-meta', record
        ? `You accepted this version on ${formatDateTime(record.acceptedAt)}.`
        : 'Not yet accepted. You will be asked to accept it the next time you open a page.'));
      const view = button('btn btn-secondary', 'View');
      view.addEventListener('click', () => openDocument(doc.id));
      row.append(info, view);
      content.append(row);
    }

    // Older versions this person accepted (kept as a record).
    const currentIds = new Set(current.map((c) => c.id));
    const earlier = accepted.filter((a) => !currentIds.has(a.id));
    if (earlier.length) {
      const details = el('details', 'agreement-earlier');
      details.append(el('summary', '', `Earlier versions you accepted (${earlier.length})`));
      const list = el('ul');
      for (const a of earlier) {
        const li = el('li');
        li.append(el('span', '', `${a.label} ${a.versionLabel} · accepted ${formatDateTime(a.acceptedAt)}`));
        const view = button('btn-link', 'View');
        view.addEventListener('click', () => openDocument(a.id));
        li.append(view);
        list.append(li);
      }
      details.append(list);
      content.append(details);
    }

    // Who to contact about personal data (supplied by the school).
    const contact = el('p', 'dash-muted settings-lead');
    contact.append(el('strong', '', 'Questions about your personal data: '),
      document.createTextNode(privacyContact || 'the contact has not been provided by the school yet.'));
    content.append(contact);
  } catch (error) {
    content.replaceChildren(el('p', 'dash-muted settings-lead', error.message));
  }
}

init();