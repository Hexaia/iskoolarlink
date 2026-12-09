// frontend/js/auth/set-password.js
// Shared by two pages that open from email links:
//   reset-password.html     <body data-mode="reset">   (Forgot password)
//   accept-invitation.html  <body data-mode="invite">  (new applicant)
// Steps: read the token from the link -> ask the server if it is still
// valid -> show the form -> check the password rules as the person
// types -> send -> go to the sign-in page with a success message.

import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, setupPasswordToggle, gateSubmit } from '/js/core/forms.js';

const MODE = document.body.dataset.mode; // 'reset' or 'invite'

const ENDPOINTS = {
  reset: { check: '/api/auth/reset-password/check', submit: '/api/auth/reset-password' },
  invite: { check: '/api/auth/invitations/check', submit: '/api/auth/invitations/accept' },
};

// The same rules the server enforces (backend/utils/security.js).
// Showing them live helps people choose a valid password first time.
const RULES = [
  { id: 'length', test: (p) => p.length >= 12 },
  { id: 'upper', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', test: (p) => /[a-z]/.test(p) },
  { id: 'number', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

const panels = {
  loading: document.getElementById('state-loading'),
  invalid: document.getElementById('state-invalid'),
  form: document.getElementById('state-form'),
};
const form = document.getElementById('password-form');
const passwordInput = document.getElementById('password');
const confirmInput = document.getElementById('confirmPassword');
const submitButton = document.getElementById('submit-button');

let token = '';

function show(name) {
  Object.entries(panels).forEach(([key, el]) => { el.hidden = key !== name; });
}

/** Reads the token from "...#token=abc123" and removes it from the address bar. */
function readToken() {
  const match = window.location.hash.match(/token=([a-f0-9]{64})/);
  // Clear the token from the address so it isn't left in the browser
  // history or shown on screen; we keep it in memory only.
  window.history.replaceState(null, '', window.location.pathname);
  return match ? match[1] : '';
}

/** Ticks each rule in the checklist as it is met. */
function updateRules() {
  const value = passwordInput.value;
  for (const rule of RULES) {
    const item = document.querySelector(`[data-rule="${rule.id}"]`);
    const met = rule.test(value);
    item.classList.toggle('is-met', met);
    item.querySelector('.visually-hidden').textContent = met ? '(done)' : '(not yet)';
  }
}

async function checkLink() {
  token = readToken();
  if (!token) {
    show('invalid');
    return;
  }
  try {
    const data = await api.post(ENDPOINTS[MODE].check, { token });
    if (MODE === 'invite') {
      const { invitation } = data;
      document.getElementById('greeting').textContent = `Welcome, ${invitation.firstName}.`;
      document.getElementById('info-name').textContent = `${invitation.firstName} ${invitation.lastName}`;
            if (invitation.role === 'admin') {
        // Administrators have a position instead of a Student ID.
        document.getElementById('invite-subtitle').textContent =
          'Set a password to activate your IskoolarLink administrator account.';
        document.getElementById('info-id-label').textContent = 'Role';
        document.getElementById('info-student-number').textContent =
          invitation.positionTitle ? `Administrator · ${invitation.positionTitle}` : 'Administrator';
      } else {
        document.getElementById('info-student-number').textContent = invitation.studentNumber;
      }
      document.getElementById('info-email').textContent = invitation.email;
    } else {
      document.getElementById('info-email').textContent = data.email;
    }
    show('form');
        // "Activate account" / "Save password" stays gray until the password is valid (revision 8).
    gateSubmit(form, submitButton, {
      checks: [
        ['a password that meets every rule', () => RULES.every((rule) => rule.test(passwordInput.value))],
        ['matching passwords', () => confirmInput.value !== '' && confirmInput.value === passwordInput.value],
      ],
    });
    passwordInput.focus();
  } catch (error) {
    document.getElementById('invalid-message').textContent = error.message;
    show('invalid');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(form);

  const password = passwordInput.value;
  const confirmPassword = confirmInput.value;

  // Check in the browser first (the server checks again).
  const problems = {};
  if (!RULES.every((rule) => rule.test(password))) {
    problems.password = 'Your password does not meet all the rules below.';
  }
  if (!confirmPassword) problems.confirmPassword = 'Type the same password again.';
  else if (confirmPassword !== password) problems.confirmPassword = 'The two passwords do not match.';
  if (Object.keys(problems).length) {
    showFieldErrors(form, problems).focus();
    return;
  }

  setBusy(submitButton, true, MODE === 'invite' ? 'Activating...' : 'Saving...');
  try {
    const data = await api.post(ENDPOINTS[MODE].submit, { token, password, confirmPassword });
    window.location.assign(data.redirectTo);
  } catch (error) {
    setBusy(submitButton, false);
    if (error.status === 400 && error.details && (error.details.password || error.details.confirmPassword)) {
      showFieldErrors(form, error.details).focus();
    } else if (error.status === 400) {
      // The link expired or was used while the page was open.
      document.getElementById('invalid-message').textContent = error.message;
      show('invalid');
    } else {
      await showDialog({ title: 'Something went wrong.', message: error.message });
    }
  }
});

passwordInput.addEventListener('input', updateRules);
setupPasswordToggle(passwordInput, document.getElementById('toggle-password'));
setupPasswordToggle(confirmInput, document.getElementById('toggle-confirm'));
document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });

updateRules();
checkLink();