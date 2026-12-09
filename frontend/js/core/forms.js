// frontend/js/core/forms.js
// Small helpers every form uses:
//   showFieldErrors(form, { password: 'Password is required.' })
//   clearFieldErrors(form)
//   setBusy(button, true, 'Signing in...')  -> disables + spinner
//   setupPasswordToggle(input, button)      -> Show / Hide button
//   gateSubmit(form, button, { checks })    -> button stays gray until the form is complete

/**
 * Puts a red message under each named field and marks it invalid.
 * Each field needs:  <input name="password" aria-describedby="password-error">
 *                    <p class="field-error" id="password-error"></p>
 * Returns the first invalid input (so the page can focus it).
 */
export function showFieldErrors(form, details = {}) {
  let first = null;
  for (const [name, message] of Object.entries(details)) {
    const input = form.elements.namedItem(name);
    const slot = form.querySelector(`#${CSS.escape(name)}-error`);
    if (input && input.setAttribute) {
      input.setAttribute('aria-invalid', 'true');
      if (!first) first = input;
    }
    if (slot) slot.textContent = message;
  }
  return first;
}

/** Removes all red messages and invalid markings from a form. */
export function clearFieldErrors(form) {
  form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  form.querySelectorAll('.field-error').forEach((el) => { el.textContent = ''; });
}

/**
 * Shows that a button is working: disabled, spinner, temporary label.
 * Call again with busy=false to restore it.
 */
export function setBusy(button, busy, busyText = 'Please wait...') {
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    button.append(spinner, document.createTextNode(` ${busyText}`));
  } else {
    // A button kept gray by gateSubmit stays gray until the form is complete.
    button.disabled = button.dataset.blocked === 'true';
    button.removeAttribute('aria-busy');
    button.textContent = button.dataset.originalText || button.textContent;
  }
}

/** Makes a "Show"/"Hide" button reveal or hide a password field. */
export function setupPasswordToggle(input, button) {
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? 'Hide' : 'Show';
    button.setAttribute('aria-pressed', String(show));
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    input.focus();
  });
}

/**
 * Keeps a form's submit button gray (disabled) until every required field
 * is filled in and valid, and shows what is still missing under it
 * (revision 8). Used by the create-account forms.
 *   - every visible field marked `required` must be filled and pass the
 *     browser's own check (e.g. a real email format)
 *   - `checks`: extra rules as [label, () => true when OK], e.g.
 *     ['matching passwords', () => a.value === b.value]
 * The server still checks everything when the form is sent.
 * Returns { refresh } for pages that fill or reset the form in code.
 */
export function gateSubmit(form, button, { checks = [] } = {}) {
  const hint = document.createElement('p');
  hint.className = 'submit-hint';
  hint.id = `${button.id || 'submit'}-needed`;
  hint.setAttribute('aria-live', 'polite');
  button.insertAdjacentElement('afterend', hint);

  // "Middle name (optional)" → "Middle name"; a radio group uses its legend.
  const labelOf = (el) => {
    let text = '';
    if (el.type === 'radio') {
      const legend = el.closest('fieldset') && el.closest('fieldset').querySelector('legend');
      text = legend ? legend.textContent : el.name;
    } else {
      const label = el.id && form.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      text = label ? label.textContent : el.name;
    }
    return text.replace(/\(optional\)|\*|…|:/gi, '').replace(/\s+/g, ' ').trim();
  };

  function missing() {
    const out = [];
    const radios = new Set();
    for (const el of form.elements) {
      if (!el.required || el.disabled || el.closest('[hidden]')) continue;
      if (el.type === 'radio') {
        if (radios.has(el.name)) continue;
        radios.add(el.name);
        if (!form.querySelector(`input[name="${CSS.escape(el.name)}"]:checked`)) out.push(labelOf(el));
      } else if (el.type === 'checkbox') {
        if (!el.checked) out.push(labelOf(el));
      } else if (!String(el.value).trim() || !el.checkValidity()) {
        out.push(labelOf(el));
      }
    }
    for (const [label, ok] of checks) if (!ok()) out.push(label);
    return [...new Set(out)];
  }

  function refresh() {
    if (button.getAttribute('aria-busy') === 'true') return; // sending right now
    const list = missing();
    const blocked = list.length > 0;
    button.dataset.blocked = String(blocked);
    button.disabled = blocked;
    hint.textContent = blocked ? `Still needed: ${list.join(', ')}.` : '';
  }

  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('reset', () => setTimeout(refresh, 0));
  refresh();
  return { refresh };
}