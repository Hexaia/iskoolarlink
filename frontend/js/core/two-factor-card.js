// frontend/js/core/two-factor-card.js
// The "Two-factor authentication" card in Settings (admin and student).
// The page only needs <div id="two-factor-card"></div> and this script:
// it builds the card and its dialog itself.

import { api } from '/js/core/api.js';
import { openStaticDialog, showDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';
import { renderCodes, copyCodes, downloadCodes } from '/js/core/recovery-codes.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text) {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
}

// ---------------- the dialog (password, then the new codes) ----------------
function buildDialog() {
  const dialog = el('dialog', 'dialog');
  dialog.id = 'recovery-dialog';
  dialog.setAttribute('aria-labelledby', 'recovery-dialog-title');

  const header = el('div', 'dialog-header');
  const title = el('h2', 'dialog-title', 'Create new recovery codes');
  title.id = 'recovery-dialog-title';
  const close = button('dialog-close', '×');
  close.dataset.dialogClose = '';
  close.setAttribute('aria-label', 'Close');
  header.append(title, close);

  // Step 1: password
  const form = el('form');
  form.noValidate = true;
  const body1 = el('div', 'dialog-body');
  body1.append(el('p', 'dialog-text', 'Your current recovery codes will stop working. Enter your password to continue.'));
  const field = el('div', 'field');
  const label = el('label', 'label', 'Password');
  label.htmlFor = 'recovery-password';
  const input = el('input', 'input');
  Object.assign(input, { id: 'recovery-password', name: 'password', type: 'password', autocomplete: 'current-password' });
  // Own ids: the Settings page has its own "password-error" already.
  input.setAttribute('aria-describedby', 'recovery-password-error');
  const error = el('p', 'field-error');
  error.id = 'recovery-password-error';
  field.append(label, input, error);
  body1.append(field);
  const actions1 = el('div', 'dialog-actions');
  const cancel = button('btn btn-secondary', 'Cancel');
  cancel.dataset.dialogClose = '';
  const submit = el('button', 'btn btn-primary', 'Create codes');
  submit.type = 'submit';
  actions1.append(cancel, submit);
  form.append(body1, actions1);

  // Step 2: the codes
  const step2 = el('div');
  step2.hidden = true;
  const body2 = el('div', 'dialog-body');
  body2.append(el('p', 'dialog-text', 'Save these now. You won’t see them again, and your old codes no longer work.'));
  const list = el('ol', 'recovery-list');
  const buttons = el('div', 'recovery-buttons');
  const copy = button('btn btn-secondary', 'Copy');
  const download = button('btn btn-secondary', 'Download .txt');
  buttons.append(copy, download);
  const status = el('p', 'settings-saved');
  status.setAttribute('role', 'status');
  body2.append(list, buttons, status);
  const actions2 = el('div', 'dialog-actions');
  const done = button('btn btn-primary', 'Done');
  done.dataset.dialogClose = '';
  actions2.append(done);
  step2.append(body2, actions2);

  dialog.append(header, form, step2);
  document.body.append(dialog);
  const setError = (message) => {
    error.textContent = message || '';
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  };
  return { dialog, form, input, submit, step2, list, copy, download, status, setError };
}

// ---------------- the card ----------------
async function init() {
  const slot = document.getElementById('two-factor-card');
  if (!slot) return;

  const card = el('section', 'card profile-card');
  card.setAttribute('aria-labelledby', 'two-factor-title');
  const heading = el('h2', 'review-section-title', 'Two-factor authentication');
  heading.id = 'two-factor-title';
  const lead = el('p', 'dash-muted settings-lead', 'Loading…');
  const statusLine = el('p', 'two-factor-status');
  const actions = el('div', 'add-actions');
  const create = button('btn btn-secondary', 'Create new recovery codes');
  actions.append(create);
  card.append(heading, lead, statusLine, actions);
  slot.replaceWith(card);

  const d = buildDialog();
  let codes = [];

  async function refresh() {
    try {
      const { twoFactor } = await api.get('/api/account/two-factor');
      lead.textContent = `On for every sign-in. After your password, a 6-digit code is emailed to ${twoFactor.maskedEmail}.`;
      statusLine.replaceChildren();
      const strong = el('strong', '', 'Recovery codes: ');
      statusLine.append(strong, document.createTextNode(
        twoFactor.total === 0
          ? 'none yet. Create a set so you can sign in if email is unavailable.'
          : `${twoFactor.remaining} of ${twoFactor.total} left.`
      ));
      statusLine.classList.toggle('is-low', twoFactor.total === 0 || twoFactor.remaining <= 3);
    } catch (error) {
      lead.textContent = error.message;
    }
  }

  create.addEventListener('click', () => {
    codes = [];
    d.form.hidden = false;
    d.step2.hidden = true;
    d.form.reset();
    d.setError('');
    d.status.textContent = '';
    openStaticDialog(d.dialog);
    d.input.focus();
  });

  d.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    d.setError('');
    if (!d.input.value) {
      d.setError('Enter your password.');
      d.input.focus();
      return;
    }
    setBusy(d.submit, true, 'Creating...');
    try {
      ({ codes } = await api.post('/api/account/two-factor/recovery-codes', { password: d.input.value }));
      d.input.value = '';
      renderCodes(d.list, codes);
      d.form.hidden = true;
      d.step2.hidden = false;
      refresh();
    } catch (error) {
      if (error.details && error.details.password) {
        d.setError(error.details.password);
        d.input.focus();
      } else {
        d.dialog.close();
        await showDialog({ title: 'New codes were not created.', message: error.message, confirmText: 'Close' });
      }
    } finally {
      setBusy(d.submit, false);
    }
  });

  d.copy.addEventListener('click', async () => {
    d.status.textContent = (await copyCodes(codes)) ? 'Copied.' : 'Could not copy. Use Download instead.';
  });
  d.download.addEventListener('click', () => {
    downloadCodes(codes);
    d.status.textContent = 'Downloaded.';
  });
  d.dialog.addEventListener('close', () => {
    codes = [];
    d.list.replaceChildren(); // don't leave the codes in the page
  });

  refresh();
}

init();