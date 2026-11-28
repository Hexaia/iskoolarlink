// frontend/js/core/dialog.js
// Pop-up messages in the IskoolarLink style (INVALID, LOGINERROR,
// RESETLINK... screens): title with a × button, a message, optional red
// lines, and a full-width button. Uses the browser's built-in <dialog>
// element, which handles focus, the Esc key and the dark backdrop.
//
//   import { showDialog } from '/js/core/dialog.js';
//   await showDialog({ title: "We couldn't sign you in.", message: '...', confirmText: 'Try again' });
//   const yes = await showDialog({ title: 'Reject application?', confirmText: 'Reject',
//                                  cancelText: 'Cancel', danger: true });
//
// Returns a Promise: true if the main button was pressed, false otherwise
// (× button, Esc, a click outside, or the cancel button).
// All text is inserted with textContent, never as HTML, so a message can
// never inject code into the page.

export function showDialog({
  title,
  message = '',
  errors = [],            // red lines, e.g. ['Password is required.']
  confirmText = 'OK',
  cancelText = null,      // adds a second, secondary button
  danger = false,         // red main button for destructive actions
} = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog';
    dialog.setAttribute('aria-labelledby', 'dialog-title');

    // ---- header: title + × ----
    const header = document.createElement('div');
    header.className = 'dialog-header';
    const heading = document.createElement('h2');
    heading.className = 'dialog-title';
    heading.id = 'dialog-title';
    heading.textContent = title;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dialog-close';
    close.setAttribute('aria-label', 'Close');
    close.textContent = '×';
    close.addEventListener('click', () => dialog.close());
    header.append(heading, close);

    // ---- body ----
    const body = document.createElement('div');
    body.className = 'dialog-body';
    if (message) {
      const text = document.createElement('p');
      text.className = 'dialog-text';
      text.textContent = message;
      body.append(text);
    }
    if (errors.length) {
      const list = document.createElement('div');
      list.className = 'dialog-errors';
      list.setAttribute('role', 'alert');
      for (const line of errors) {
        const p = document.createElement('p');
        p.textContent = line;
        list.append(p);
      }
      body.append(list);
    }

    // ---- buttons ----
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    let result = false;
    if (cancelText) {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn btn-secondary';
      cancel.textContent = cancelText;
      cancel.addEventListener('click', () => dialog.close());
      actions.append(cancel);
    }
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    confirm.textContent = confirmText;
    confirm.addEventListener('click', () => {
      result = true;
      dialog.close();
    });
    actions.append(confirm);

    dialog.append(header, body, actions);
    document.body.append(dialog);

    // Clicking the dark backdrop closes the dialog (like pressing Esc).
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });

    dialog.showModal();
    confirm.focus();
  });
}

/**
 * Opens a <dialog> that already exists in the page's HTML (for dialogs
 * with a form inside, like "Reset your password"). Wires up its × button
 * and outside-click, and returns the element.
 */
export function openStaticDialog(dialog) {
  if (!dialog.dataset.wired) {
    dialog.querySelectorAll('[data-dialog-close]').forEach((btn) =>
      btn.addEventListener('click', () => dialog.close())
    );
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.dataset.wired = 'true';
  }
  dialog.showModal();
  return dialog;
}