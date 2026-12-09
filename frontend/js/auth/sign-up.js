// frontend/js/auth/sign-up.js
// Student sign-up:
//   1. the form (who they are, number, name, birth date, email, password)
//      with the school's User Agreement and Data Privacy Notice
//   2. the 6-digit code emailed to them
//   3. "with the registrar" until an administrator approves it once
// The server remembers this browser's sign-up, so a refresh continues
// where the person left off. Every check is repeated on the server.

import { api, ApiError } from '/js/core/api.js';
import '/js/core/fields.js'; // smart fields: student numbers, emails, names
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, setupPasswordToggle, gateSubmit } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
const form = $('signup-form');
const codeForm = $('code-form');
const resendButton = $('resend-button');
let notice = null;
let countdownTimer = null;

// Same rules as the server (backend/utils/security.js).
const RULES = [
  { id: 'length', test: (p) => p.length >= 12 },
  { id: 'upper', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', test: (p) => /[a-z]/.test(p) },
  { id: 'number', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

const NUMBER_TEXT = {
  continuing: ['Student number', 'As on your registration form, e.g. 2026-00142.', '2026-00142'],
  returnee: ['Student number', 'Your student number from before you stopped, e.g. 2023-00142.', '2023-00142'],
  freshman: ['Control number', 'The control or admission number you received when you passed the entrance exam.', ''],
};

const STATUS_TEXT = {
  pending_review: 'Your email is verified. The registrar will now review your sign-up once.',
  needs_documents: 'The registrar needs a document from you to confirm who you are. Check your email for instructions.',
};

// ---------------- views ----------------
function show(view) {
  for (const name of ['loading', 'closed', 'code', 'done']) $(`view-${name}`).hidden = name !== view;
  form.hidden = view !== 'form';
}

function showCode(current, message = '') {
  $('masked-email').textContent = current.maskedEmail;
  $('ttl').textContent = current.expiresInMinutes;
  const box = $('code-notice');
  box.textContent = message;
  box.hidden = !message;
  clearFieldErrors(codeForm);
  codeForm.reset();
  show('code');
  $('code').focus();
}

function showDone(current) {
  $('done-text').textContent = `${current.typeLabel} sign-up for ${current.maskedEmail}. ${STATUS_TEXT[current.status] || ''}`;
  show('done');
}

function showCurrent(current) {
  if (current.status === 'email_unverified') {
    showCode(current);
    startCountdown(0);
  } else {
    showDone(current);
  }
}

/** Disables "Resend code" for `seconds`, showing the time left. */
function startCountdown(seconds) {
  clearInterval(countdownTimer);
  let left = Math.max(0, Math.round(seconds));
  const tick = () => {
    if (left <= 0) {
      clearInterval(countdownTimer);
      resendButton.disabled = false;
      resendButton.textContent = 'Resend code';
      return;
    }
    resendButton.disabled = true;
    resendButton.textContent = `Resend code in ${left}s`;
    left -= 1;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

// ---------------- step 1: the form ----------------
function setType(type) {
  const [label, hint, placeholder] = NUMBER_TEXT[type];
  $('idNumber-label').textContent = label;
  $('idNumber-hint').textContent = hint;
  $('idNumber').placeholder = placeholder;
}

function updateRules() {
  const value = $('password').value;
  for (const rule of RULES) {
    const item = document.querySelector(`[data-rule="${rule.id}"]`);
    const met = rule.test(value);
    item.classList.toggle('is-met', met);
    item.querySelector('.visually-hidden').textContent = met ? '(done)' : '(not yet)';
  }
}

function fillNotice() {
  $('notice-title').textContent = notice.title;
  $('notice-meta').textContent = `Version ${notice.versionLabel} · Effective ${new Date(`${notice.effectiveDate}T00:00:00+08:00`)
    .toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric' })}`;
  $('notice-text').textContent = notice.body;
  $('agree-label').textContent = `I have read and agree to the User Agreement and Data Privacy Notice (version ${notice.versionLabel}).`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(form);
  $('form-error').textContent = '';
  const data = new FormData(form);
  const body = {
    requestType: data.get('requestType') || '',
    idNumber: data.get('idNumber'),
    lastName: data.get('lastName'),
    firstName: data.get('firstName'),
    middleName: data.get('middleName'),
    birthDate: data.get('birthDate'),
    email: data.get('email'),
    password: data.get('password'),
    confirmPassword: data.get('confirmPassword'),
    agree: $('agree').checked,
    noticeId: notice.id,
  };

  // Quick checks first, so obvious gaps are shown without a round trip.
  const errors = {};
  if (!body.requestType) errors.requestType = 'Choose who you are.';
  if (!body.agree) errors.agree = 'You must read and agree to the notice to sign up.';
  if (body.password !== body.confirmPassword) errors.confirmPassword = 'The two passwords do not match.';
  if (Object.keys(errors).length) {
    const first = showFieldErrors(form, errors);
    (first || $('signup-title')).focus();
    return;
  }

  const button = $('signup-button');
  setBusy(button, true, 'Sending code...');
  try {
    const { current } = await api.post('/api/signup', body);
    $('password').value = '';
    $('confirmPassword').value = '';
    showCode(current);
    startCountdown(current.resendInSeconds);
  } catch (error) {
    if (error instanceof ApiError && error.details && Object.keys(error.details).length) {
      const first = showFieldErrors(form, error.details);
      $('form-error').textContent = error.message;
      if (first) first.focus();
    } else if (error instanceof ApiError && error.status === 409 && /Notice was updated/.test(error.message)) {
      await showDialog({ title: 'The notice was updated.', message: error.message, confirmText: 'Reload' });
      window.location.reload();
    } else {
      $('form-error').textContent = error.message;
    }
  } finally {
    setBusy(button, false);
  }
});

// ---------------- step 2: the code ----------------
async function sessionEnded(error) {
  await showDialog({ title: 'Please start again.', message: error.message, confirmText: 'OK' });
  window.location.reload();
}

codeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(codeForm);
  const code = $('code').value.trim();
  if (!/^\d{6}$/.test(code)) {
    showFieldErrors(codeForm, { code: 'Enter the 6-digit code from the email.' });
    $('code').focus();
    return;
  }
  const button = $('verify-button');
  setBusy(button, true, 'Checking...');
  try {
    const { current } = await api.post('/api/signup/verify', { code });
    clearInterval(countdownTimer);
    showDone(current);
  } catch (error) {
    if (error instanceof ApiError && error.details && error.details.restart) await sessionEnded(error);
    else {
      showFieldErrors(codeForm, { code: error.message });
      $('code').select();
    }
  } finally {
    setBusy(button, false);
  }
});

resendButton.addEventListener('click', async () => {
  setBusy(resendButton, true, 'Sending...');
  try {
    const { current } = await api.post('/api/signup/resend');
    setBusy(resendButton, false);
    showCode(current, 'A new code was sent. Only the newest code works.');
    startCountdown(current.resendInSeconds);
  } catch (error) {
    setBusy(resendButton, false);
    if (error instanceof ApiError && error.details && error.details.restart) await sessionEnded(error);
    else {
      $('code-notice').textContent = error.message;
      $('code-notice').hidden = false;
      if (error.details && error.details.retryAfterSeconds) startCountdown(error.details.retryAfterSeconds);
    }
  }
});

$('restart-button').addEventListener('click', async () => {
  const yes = await showDialog({
    title: 'Start over?',
    message: 'The code sent to this email will stop working. You can then sign up again with the right email.',
    confirmText: 'Start over',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  try { await api.post('/api/signup/restart'); } catch { /* the old sign-up expires by itself */ }
  window.location.reload();
});

// ---------------- start ----------------
async function main() {
  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = new Date().getFullYear(); });
  form.querySelectorAll('input[name="requestType"]').forEach((radio) => {
    radio.addEventListener('change', () => setType(radio.value));
  });
  $('password').addEventListener('input', updateRules);
  setupPasswordToggle($('password'), $('toggle-password'));
  $('code').addEventListener('input', (event) => { event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6); });
  // A birth date can't be in the future.
  $('birthDate').max = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

  let info;
  try {
    info = await api.get('/api/signup');
  } catch (error) {
    $('closed-reason').textContent = error.message;
    show('closed');
    return;
  }
  if (info.current) {
    showCurrent(info.current);
    return;
  }
  if (!info.open) {
    $('closed-reason').textContent = info.reason;
    show('closed');
    return;
  }
  notice = info.notice;
  fillNotice();
  updateRules();
  show('form');
    // "Continue" stays gray until everything is filled in and valid (revision 8).
  gateSubmit(form, $('signup-button'), {
    checks: [
      ['who you are', () => Boolean(form.querySelector('input[name="requestType"]:checked'))],
      ['a number in the right format', () => {
        const type = (form.querySelector('input[name="requestType"]:checked') || {}).value;
        const typed = $('idNumber').value.trim();
        if (!type || !typed) return true; // already listed as missing
        return type === 'freshman' ? /^[A-Za-z0-9][A-Za-z0-9-]{2,29}$/.test(typed) : /^\d{4}-?\d{5}$/.test(typed);
      }],
      ['a password that meets every rule', () => RULES.every((rule) => rule.test($('password').value))],
      ['matching passwords', () => $('confirmPassword').value !== '' && $('confirmPassword').value === $('password').value],
      ['agreement to the notice', () => $('agree').checked],
    ],
  });
}

main();