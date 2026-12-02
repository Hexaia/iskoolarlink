// frontend/js/auth/verify.js
// Second sign-in step (two-factor): the 6-digit emailed code, or a
// one-time recovery code. The password step (sign-in page) stores what
// the server said in sessionStorage so this page can show it at once.

import { api, ApiError } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(window.location.search);
const portal = params.get('portal') === 'admin' ? 'admin' : 'student';
const signInUrl = `/pages/auth/sign-in.html${portal === 'admin' ? '?portal=admin' : ''}`;

const codeForm = $('code-form');
const recoveryForm = $('recovery-form');
const resendButton = $('resend-button');
let countdownTimer = null;

// ---------------- helpers ----------------
function showNotice(text, kind = 'info') {
  const notice = $('notice');
  notice.className = `alert alert-${kind} auth-notice`;
  notice.textContent = text;
  notice.hidden = !text;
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

function goToSignIn() {
  sessionStorage.removeItem('iskoolarlink.2fa');
  window.location.replace(`${signInUrl}${portal === 'admin' ? '&' : '?'}expired=1`);
}

function switchView(view) {
  $('code-view').hidden = view !== 'code';
  $('recovery-view').hidden = view !== 'recovery';
  (view === 'code' ? $('code') : $('recovery')).focus();
}

/** Signed in: maybe warn about few recovery codes, then go on. */
async function finish(data) {
  sessionStorage.removeItem('iskoolarlink.2fa');
  if (typeof data.recoveryCodesLeft === 'number' && data.recoveryCodesLeft <= 3) {
    await showDialog({
      title: data.recoveryCodesLeft === 0 ? 'That was your last recovery code.' : `Only ${data.recoveryCodesLeft} recovery codes left.`,
      message: 'Create a new set of recovery codes in Settings so you can still sign in if email is unavailable.',
      confirmText: 'OK',
    });
  }
  window.location.replace(data.redirectTo);
}

/** Shows a problem from the server in the right place. */
function handleError(error, form, field) {
  if (!(error instanceof ApiError)) {
    showFieldErrors(form, { [field]: 'Something went wrong. Please try again.' });
    return;
  }
  if (error.status === 401) {
    showDialog({ title: 'Please sign in again.', message: error.message, confirmText: 'OK' }).then(goToSignIn);
    return;
  }
  const message = (error.details && error.details[field]) || error.message;
  showFieldErrors(form, { [field]: message });
  // The code is used up (expired, cancelled): make resending easy.
  if (form === codeForm && (error.status === 410 || error.status === 429) && !resendButton.disabled) {
    resendButton.focus();
  }
}

// ---------------- the emailed code ----------------
$('code').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); // digits only
});

codeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(codeForm);
  const code = $('code').value.trim();
  if (!/^\d{6}$/.test(code)) {
    showFieldErrors(codeForm, { code: 'Enter the 6-digit code from the email.' }).focus();
    return;
  }
  const button = $('verify-button');
  setBusy(button, true, 'Verifying...');
  try {
    const data = await api.post('/api/auth/2fa/verify', { code });
    await finish(data);
  } catch (error) {
    setBusy(button, false);
    $('code').value = '';
    handleError(error, codeForm, 'code');
    if (!(error instanceof ApiError) || error.status !== 401) $('code').focus();
  }
});

resendButton.addEventListener('click', async () => {
  clearFieldErrors(codeForm);
  setBusy(resendButton, true, 'Sending...');
  try {
    const data = await api.post('/api/auth/2fa/resend', {});
    setBusy(resendButton, false);
    showNotice(`A new code was sent to ${data.maskedEmail}. Earlier codes no longer work.`, 'success');
    $('ttl').textContent = data.expiresInMinutes;
    startCountdown(data.resendInSeconds);
    $('code').focus();
  } catch (error) {
    setBusy(resendButton, false);
    if (error instanceof ApiError && error.status === 401) {
      handleError(error, codeForm, 'code');
      return;
    }
    showNotice(error.message, 'error');
    const wait = error.details && error.details.retryAfterSeconds;
    if (wait) startCountdown(wait);
  }
});

// ---------------- recovery code ----------------
$('show-recovery').addEventListener('click', () => switchView('recovery'));
$('show-code').addEventListener('click', () => switchView('code'));

recoveryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(recoveryForm);
  const code = $('recovery').value.trim();
  if (code.replace(/[^A-Za-z0-9]/g, '').length !== 10) {
    showFieldErrors(recoveryForm, { code: 'Enter a recovery code like ABCDE-FGHJK.' }).focus();
    return;
  }
  const button = $('recovery-button');
  setBusy(button, true, 'Checking...');
  try {
    const data = await api.post('/api/auth/2fa/recovery', { code });
    await finish(data);
  } catch (error) {
    setBusy(button, false);
    handleError(error, recoveryForm, 'code');
  }
});

// Leaving: end the half-finished sign-in on the server too.
$('back-link').addEventListener('click', async (event) => {
  event.preventDefault();
  sessionStorage.removeItem('iskoolarlink.2fa');
  try { await api.post('/api/auth/logout', {}); } catch { /* going back anyway */ }
  window.location.assign(signInUrl);
});

// ---------------- start ----------------
async function init() {
  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
  $('eyebrow').textContent = portal === 'admin' ? 'Administrator · two-step verification' : 'Student · two-step verification';
  $('back-link').href = signInUrl;

  // What the password step told us (if this tab came from there).
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('iskoolarlink.2fa') || 'null'); } catch { saved = null; }

  try {
    const status = await api.get('/api/auth/2fa/status');
    $('masked-email').textContent = status.maskedEmail;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      goToSignIn();
      return;
    }
  }

  if (saved) {
    if (saved.expiresInMinutes) $('ttl').textContent = saved.expiresInMinutes;
    if (saved.notice) showNotice(saved.notice, 'info');
    const elapsed = (Date.now() - (saved.savedAt || Date.now())) / 1000;
    startCountdown((saved.resendInSeconds || 60) - elapsed);
  } else {
    startCountdown(0);
  }
  $('code').focus();
}

init();