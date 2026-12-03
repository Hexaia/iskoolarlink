// frontend/js/auth/signup-proof.js
// Upload page for a sign-up proof document. The registrar emails a private
// link (…/signup-proof.html#token=…) only when the student's details could
// not be matched to the official records. The token is sent to the server
// once and then removed from the address bar.

import { api, ApiError } from '/js/core/api.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
let info = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function show(view) {
  for (const name of ['loading', 'invalid', 'upload']) $(`view-${name}`).hidden = name !== view;
}

function render() {
  $('proof-intro').textContent = `Hi ${info.firstName}. The registrar couldn't confirm your sign-up (${info.typeLabel.toLowerCase()}) from the school records alone. Upload one clear photo or scan of a document below.`;
  const note = $('proof-note');
  note.textContent = info.note ? `Note from the registrar: ${info.note}` : '';
  note.hidden = !info.note;

  const kinds = $('kinds');
  const checked = document.querySelector('input[name="kind"]:checked');
  kinds.replaceChildren(...info.kinds.map((k, i) => {
    const label = el('label', 'signup-type');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'kind';
    radio.value = k.value;
    radio.checked = checked ? checked.value === k.value : (info.kinds.length === 1 && i === 0);
    const text = el('span');
    text.append(el('strong', '', k.label));
    label.append(radio, text);
    return label;
  }));
  $('file-hint').textContent = `PDF, JPG or PNG, up to ${info.maxMb} MB.`;

  const list = $('uploaded');
  list.replaceChildren(...info.uploaded.map((d) => {
    const li = el('li');
    li.append(el('strong', '', `✓ ${d.kindLabel}`), document.createTextNode(` · ${d.name}`));
    return li;
  }));
  list.hidden = info.uploaded.length === 0;
  $('upload-button').textContent = info.uploaded.length ? 'Upload another or replace' : 'Upload';
  show('upload');
}

$('proof-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const kind = document.querySelector('input[name="kind"]:checked');
  const file = $('file').files[0];
  const errors = {};
  if (!kind) errors.kind = 'Choose which document this is.';
  if (!file) errors.file = 'Choose a file.';
  else if (file.size > info.maxMb * 1024 * 1024) errors.file = `The file is larger than ${info.maxMb} MB.`;
  if (Object.keys(errors).length) {
    showFieldErrors(form, errors);
    return;
  }
  const button = $('upload-button');
  setBusy(button, true, 'Uploading...');
  try {
    info = await api.upload(`/api/signup/proof/upload/${kind.value}`, file);
    form.reset();
    render();
    const done = $('proof-note');
    done.textContent = 'Uploaded. The registrar will review it and email you the decision. You can close this page.';
    done.hidden = false;
  } catch (error) {
    if (error instanceof ApiError && error.status === 400 && /link/i.test(error.message)) {
      $('invalid-text').textContent = error.message;
      show('invalid');
    } else {
      showFieldErrors(form, { file: error.message });
    }
  } finally {
    setBusy(button, false);
    button.textContent = info.uploaded.length ? 'Upload another or replace' : 'Upload';
  }
});

async function main() {
  document.querySelectorAll('[data-year]').forEach((node) => { node.textContent = new Date().getFullYear(); });
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || '';
  // Remove the token from the address bar and the browser history.
  if (window.location.hash) history.replaceState(null, '', window.location.pathname);
  try {
    // A refresh has no token in the address any more: the session remembers the link.
    info = token ? await api.post('/api/signup/proof/open', { token }) : await api.get('/api/signup/proof');
    render();
  } catch (error) {
    $('invalid-text').textContent = error.message;
    show('invalid');
  }
}

main();