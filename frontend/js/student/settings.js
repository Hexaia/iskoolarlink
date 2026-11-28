// frontend/js/student/settings.js
// Account settings (S07): change password, and choose which notification
// emails to receive.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, setupPasswordToggle } from '/js/core/forms.js';

// ---------------- password ----------------
const passwordForm = document.getElementById('password-form');

// The same rules the server enforces (backend/utils/security.js).
const RULES = [
  { id: 'length', test: (p) => p.length >= 12 },
  { id: 'upper', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', test: (p) => /[a-z]/.test(p) },
  { id: 'number', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

function updateRules() {
  const value = passwordForm.elements.password.value;
  for (const rule of RULES) {
    const item = passwordForm.querySelector(`[data-rule="${rule.id}"]`);
    const met = rule.test(value);
    item.classList.toggle('is-met', met);
    item.querySelector('.visually-hidden').textContent = met ? '(done)' : '(not yet)';
  }
}

setupPasswordToggle(passwordForm.elements.currentPassword, document.getElementById('toggle-current'));
setupPasswordToggle(passwordForm.elements.password, document.getElementById('toggle-new'));
passwordForm.elements.password.addEventListener('input', updateRules);

passwordForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(passwordForm);
  const f = passwordForm.elements;
  const body = {
    currentPassword: f.currentPassword.value,
    password: f.password.value,
    confirmPassword: f.confirmPassword.value,
  };
  const problems = {};
  if (!body.currentPassword) problems.currentPassword = 'Enter your current password.';
  if (!RULES.every((rule) => rule.test(body.password))) problems.password = 'Your new password does not meet all the rules below.';
  if (body.password !== body.confirmPassword) problems.confirmPassword = 'The two passwords do not match.';
  if (Object.keys(problems).length) {
    showFieldErrors(passwordForm, problems).focus();
    return;
  }
  const button = document.getElementById('password-submit');
  setBusy(button, true, 'Updating...');
  try {
    await api.post('/api/account/password', body);
    passwordForm.reset();
    updateRules();
    await showDialog({
      title: 'Password updated.',
      message: 'Use your new password the next time you sign in. Your other devices were signed out.',
      confirmText: 'Done',
    });
  } catch (error) {
    const first = error.details && showFieldErrors(passwordForm, error.details);
    if (first) first.focus();
    else await showDialog({ title: 'Your password was not changed.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- notification emails ----------------
const prefsForm = document.getElementById('prefs-form');

function renderPrefs(prefs) {
  prefsForm.elements.notifyStatusUpdates.checked = prefs.notifyStatusUpdates;
  prefsForm.elements.notifyDocumentUpdates.checked = prefs.notifyDocumentUpdates;
  document.getElementById('prefs-email').textContent = `Notification emails are sent to ${prefs.email}.`;
}

prefsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = document.getElementById('prefs-submit');
  setBusy(button, true, 'Saving...');
  try {
    const { preferences } = await api.put('/api/account/preferences', {
      notifyStatusUpdates: prefsForm.elements.notifyStatusUpdates.checked,
      notifyDocumentUpdates: prefsForm.elements.notifyDocumentUpdates.checked,
    });
    renderPrefs(preferences);
    await showDialog({ title: 'Preferences saved.', message: 'Your email choices were updated.', confirmText: 'Done' });
  } catch (error) {
    await showDialog({ title: 'Your preferences were not saved.', message: error.message, confirmText: 'Close' });
  } finally {
    setBusy(button, false);
  }
});

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'student', active: 'settings' });
  updateRules();
  try {
    const { preferences } = await api.get('/api/account/preferences');
    renderPrefs(preferences);
    document.getElementById('prefs-submit').disabled = false;
  } catch (error) {
    await showDialog({ title: 'Your settings could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();