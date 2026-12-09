// frontend/js/auth/sign-in.js
// Sign-in page behaviour:
//   - one form for students and administrators (revision 8): the server
//     recognizes the account and sends each role to its own dashboard
//   - Show / Hide password
//   - checks for empty fields, then signs in through the API
//   - error dialogs from the design (INVALID, LOGINERROR)
//   - "Forgot password?" dialog (FORGOT -> RESETLINK)
//   - success messages after activating an account or resetting a password

import { api, ApiError } from '/js/core/api.js';
import '/js/core/fields.js'; // smart fields: student numbers, emails, names
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, setupPasswordToggle } from '/js/core/forms.js';

const form = document.getElementById('sign-in-form');
const submitButton = document.getElementById('sign-in-button');
const identifierInput = document.getElementById('identifier');
const passwordInput = document.getElementById('password');

// ---------------- Show / Hide password ----------------
setupPasswordToggle(passwordInput, document.getElementById('toggle-password'));

// ---------------- Sign in ----------------
form.addEventListener('submit', async (event) => {
  event.preventDefault(); // stop the browser's own page reload
  clearFieldErrors(form);

  const identifier = identifierInput.value.trim();
  const password = passwordInput.value;

  // Quick check in the browser (the server checks again).
  const missing = {};
  if (!identifier) missing.identifier = 'Email, Student ID, or control number is required.';
  if (!password) missing.password = 'Password is required.';
  if (Object.keys(missing).length) {
    showFieldErrors(form, missing);
    await showDialog({
      title: 'A few details are missing.',
      message: 'Enter your email or Student ID and your password to continue.',
      errors: Object.values(missing),
      confirmText: 'OK',
    });
    (missing.identifier ? identifierInput : passwordInput).focus();
    return;
  }

  setBusy(submitButton, true, 'Signing in...');
  try {
    const data = await api.post('/api/auth/login', {
      identifier,
      password,
      rememberMe: document.getElementById('remember-me').checked,
    });
    // Password accepted: the code page needs what the server said.
    if (data.twoFactorRequired) {
      sessionStorage.setItem('iskoolarlink.2fa', JSON.stringify({ ...data.twoFactor, savedAt: Date.now() }));
    }
    window.location.assign(data.redirectTo);
    return; // keep the button busy while the next page loads
  } catch (error) {
    setBusy(submitButton, false);
    passwordInput.value = '';
    await handleSignInError(error);
  }
});

async function handleSignInError(error) {
  if (!(error instanceof ApiError)) {
    await showDialog({ title: 'Something went wrong.', message: 'Please try again.', confirmText: 'OK' });
    return;
  }
  if (error.status === 400 && error.details) {
    showFieldErrors(form, error.details);
    await showDialog({
      title: 'A few details are missing.',
      message: 'Please check the highlighted fields.',
      errors: Object.values(error.details),
    });
    return;
  }
  if (error.status === 401) {
    await showDialog({ title: 'We couldn’t sign you in.', message: error.message, confirmText: 'Try again' });
    passwordInput.focus();
    return;
  }
  const titles = {
    403: 'This account can’t sign in.',
    423: 'Sign-in is temporarily locked.',
    429: 'Too many attempts.',
    0: 'Connection problem.',
  };
  await showDialog({ title: titles[error.status] || 'Something went wrong.', message: error.message, confirmText: 'OK' });
}

// ---------------- Forgot password ----------------
const forgotDialog = document.getElementById('forgot-dialog');
const forgotForm = document.getElementById('forgot-form');
const forgotDone = document.getElementById('forgot-done');
const forgotSubmit = document.getElementById('forgot-submit');
const forgotEmail = document.getElementById('forgot-email');

document.getElementById('open-forgot').addEventListener('click', () => {
  forgotForm.hidden = false;
  forgotDone.hidden = true;
  clearFieldErrors(forgotForm);
  // Pre-fill with the typed email, if it looks like one.
  const typed = identifierInput.value.trim();
  forgotEmail.value = typed.includes('@') ? typed : '';
  openStaticDialog(forgotDialog);
  forgotEmail.focus();
});

forgotForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFieldErrors(forgotForm);
  const email = forgotEmail.value.trim();
  if (!email) {
    showFieldErrors(forgotForm, { email: 'Enter the email address you use to sign in.' });
    forgotEmail.focus();
    return;
  }

  setBusy(forgotSubmit, true, 'Sending...');
  try {
    const data = await api.post('/api/auth/forgot-password', { email });
    document.getElementById('forgot-done-text').textContent = data.message;
    forgotForm.hidden = true;
    forgotDone.hidden = false;
    forgotDone.querySelector('.btn').focus();
  } catch (error) {
    if (error.status === 400 && error.details) {
      showFieldErrors(forgotForm, error.details);
    } else {
      forgotDialog.close();
      await showDialog({ title: 'We couldn’t send the link.', message: error.message });
    }
  } finally {
    setBusy(forgotSubmit, false);
  }
});

// ---------------- When the page opens ----------------
async function init() {
  const params = new URLSearchParams(window.location.search);
  // Old links may still say ?portal=admin; there is only one form now.
  if (params.has('portal')) {
    const url = new URL(window.location.href);
    url.searchParams.delete('portal');
    window.history.replaceState(null, '', url);
  }

  // Messages passed from other pages (?activated=1, ?reset=1, ?expired=1).
  const notices = {
    activated: 'Your account is active. Sign in with your Student ID or email and your new password.',
    reset: 'Your password has been changed. Please sign in with your new password.',
    expired: 'Your session has ended. Please sign in again.',
    signedout: 'You have signed out.',
    declined: 'You signed out without accepting the User Agreement and Data Privacy Notice. You need to accept them to use IskoolarLink; contact the registrar if you have questions.',
  };
  const key = Object.keys(notices).find((k) => params.has(k));
  if (key) {
    const notice = document.getElementById('notice');
    notice.textContent = notices[key];
    notice.hidden = false;
  }

  document.querySelectorAll('[data-year]').forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });

  // Just activated an account or changed a password: stay on this form,
  // even if this browser is still signed in to another account, so the
  // person signs in to the account they just set up. Signing in replaces
  // the old session.
  if (key === 'activated' || key === 'reset') {
    identifierInput.focus();
    return;
  }

  // Already signed in? Go straight to the right dashboard.
  try {
    const { user } = await api.get('/api/auth/me');
    window.location.replace(user.role === 'admin' ? '/pages/admin/dashboard.html' : '/pages/student/dashboard.html');
  } catch {
    identifierInput.focus(); // not signed in: stay here
  }
}

init();