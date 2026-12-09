// frontend/js/core/confirm-changes.js
// "Save these changes?" — shown before an edit form overwrites
// information that already exists. It lists every field that changed,
// with the old value (red, struck through) and the new value (green).
//
//   import { snapshotForm, confirmChanges } from '/js/core/confirm-changes.js';
//
//   // 1. Right after the form is filled with the saved values:
//   let before = snapshotForm(form);
//
//   // 2. In the submit handler, before calling the API:
//   if (!(await confirmChanges(form, before, { subject: 'Santos, Carlo' }))) return;
//
// confirmChanges returns true only when something changed AND the admin
// pressed "Save changes". If nothing changed it says so and returns false.
//
// Values are read the way they appear on screen (the chosen option's
// text, "Yes"/"No" for checkboxes), so the dialog matches what was typed.
// Passwords, files and hidden fields are never read, and neither is
// anything inside an element marked data-no-confirm.
// All text is inserted with textContent, never as HTML.

const SKIP_TYPES = new Set(['password', 'file', 'hidden', 'submit', 'button', 'reset']);

function labelFor(field, form) {
  if (field.dataset.confirmLabel) return field.dataset.confirmLabel; // set by the page when the label alone is unclear
  let text = '';
  if (field.id) {
    const label = form.querySelector(`label[for="${CSS.escape(field.id)}"]`);
    if (label) text = label.textContent;
  }
  if (!text && field.closest('label')) text = field.closest('label').textContent;
  if (!text) text = field.getAttribute('aria-label') || field.placeholder || field.name;
  return text
    .replace(/\(optional\)/i, '')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shownValue(field) {
  if (field.type === 'checkbox') return field.checked ? 'Yes' : 'No';
  if (field.tagName === 'SELECT') {
    const option = field.options[field.selectedIndex];
    return option && field.value !== '' ? option.textContent.trim() : '';
  }
  if (field.type === 'date' && field.value) {
    return new Date(`${field.value}T00:00:00`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  return field.value.trim().replace(/\s+/g, ' ');
}

/** Remembers what every field shows right now. */
export function snapshotForm(form) {
  const snapshot = new Map();
  const radiosSeen = new Set();
  for (const field of form.elements) {
    if (!field.name || SKIP_TYPES.has(field.type) || field.closest('[data-no-confirm]')) continue;
    if (field.type === 'radio') {
      if (radiosSeen.has(field.name)) continue;
      radiosSeen.add(field.name);
      const picked = form.querySelector(`input[type="radio"][name="${CSS.escape(field.name)}"]:checked`);
      const group = field.closest('fieldset');
      const legend = group && group.querySelector('legend');
      snapshot.set(field.name, {
        label: legend ? legend.textContent.replace(/\*/g, '').trim() : field.name,
        value: picked ? labelFor(picked, form) : '',
      });
      continue;
    }
    snapshot.set(field.name, { label: labelFor(field, form), value: shownValue(field) });
  }
  return snapshot;
}

/** The fields whose shown value differs from the snapshot. */
export function listChanges(form, before) {
  const after = snapshotForm(form);
  const changes = [];
  for (const [name, now] of after) {
    const old = before.has(name) ? before.get(name).value : ''; // a field added after opening starts blank
    if (old === now.value) continue;
    changes.push({ label: now.label, before: old, after: now.value });
  }
  return changes;
}

function cell(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

/**
 * Asks before saving. Resolves true to go ahead with the save.
 * @param {HTMLFormElement} form
 * @param {Map} before - from snapshotForm()
 * @param {object} [options]
 *   subject     - what is being edited, e.g. 'Santos, Carlo (2026-00003)'
 *   confirmText - main button text (default 'Save changes')
 */
export function confirmChanges(form, before, { subject = '', confirmText = 'Save changes' } = {}) {
  const changes = listChanges(form, before);

  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog changes-dialog';
    dialog.setAttribute('aria-labelledby', 'changes-title');

    const header = document.createElement('div');
    header.className = 'dialog-header';
    const heading = cell('h2', 'dialog-title', changes.length ? 'Save these changes?' : 'No changes to save.');
    heading.id = 'changes-title';
    const close = cell('button', 'dialog-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => dialog.close());
    header.append(heading, close);

    const body = document.createElement('div');
    body.className = 'dialog-body';
    if (!changes.length) {
      body.append(cell('p', 'dialog-text', 'Nothing was changed, so there is nothing to save.'));
    } else {
      if (subject) {
        const who = cell('p', 'dialog-text', 'Editing: ');
        who.append(cell('strong', '', subject));
        body.append(who);
      }
      const table = document.createElement('table');
      table.className = 'changes-table';
      const head = document.createElement('thead');
      const headRow = document.createElement('tr');
      headRow.append(cell('th', '', 'Field'), cell('th', '', 'Before'), cell('th', '', 'After'));
      head.append(headRow);
      const rows = document.createElement('tbody');
      for (const change of changes) {
        const row = document.createElement('tr');
        const old = cell('td', 'change-before', '');
        old.append(change.before ? cell('del', '', change.before) : cell('span', 'change-empty', '(blank)'));
        const now = cell('td', 'change-after', '');
        now.append(change.after ? cell('ins', '', change.after) : cell('span', 'change-empty', '(blank)'));
        row.append(cell('th', '', change.label), old, now);
        rows.append(row);
      }
      table.append(head, rows);
      const wrap = document.createElement('div');
      wrap.className = 'changes-table-wrap';
      wrap.append(table);
      body.append(wrap);
    }

    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    let result = false;
    const back = cell('button', 'btn btn-secondary', changes.length ? 'Keep editing' : 'OK');
    back.type = 'button';
    back.addEventListener('click', () => dialog.close());
    actions.append(back);
    let save = null;
    if (changes.length) {
      save = cell('button', 'btn btn-primary', confirmText);
      save.type = 'button';
      save.addEventListener('click', () => {
        result = true;
        dialog.close();
      });
      actions.append(save);
    }

    dialog.append(header, body, actions);
    document.body.append(dialog);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    (save || back).focus();
  });
}