// frontend/js/core/forms.js
// Small helpers every form uses:
//   showFieldErrors(form, { password: 'Password is required.' })
//   clearFieldErrors(form)
//   setBusy(button, true, 'Signing in...')  -> disables + spinner
//   setupPasswordToggle(input, button)      -> Show / Hide button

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
    button.disabled = false;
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