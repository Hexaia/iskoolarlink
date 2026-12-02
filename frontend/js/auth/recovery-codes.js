// frontend/js/auth/recovery-codes.js
// Shown once, right after a sign-in when the account has no recovery
// codes yet: creates the first set, shows it, and asks the person to
// confirm they saved it before going to the dashboard.

import { api, ApiError } from '/js/core/api.js';
import { renderCodes, copyCodes, downloadCodes } from '/js/core/recovery-codes.js';

const $ = (id) => document.getElementById(id);
const HOME = { admin: '/pages/admin/dashboard.html', student: '/pages/student/dashboard.html' };
let codes = [];
let home = '/';

function show(state) {
  ['loading', 'codes', 'error'].forEach((s) => { $(`state-${s}`).hidden = s !== state; });
}

$('copy-button').addEventListener('click', async () => {
  $('copy-status').textContent = (await copyCodes(codes)) ? 'Copied.' : 'Could not copy. Use Download instead.';
});
$('download-button').addEventListener('click', () => {
  downloadCodes(codes);
  $('copy-status').textContent = 'Downloaded.';
});
$('saved-check').addEventListener('change', (e) => { $('continue-button').disabled = !e.target.checked; });
$('continue-button').addEventListener('click', () => {
  codes = [];
  window.location.replace(home);
});

async function init() {
  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
  try {
    const { user } = await api.get('/api/auth/me');
    home = HOME[user.role] || '/';
    $('error-continue').href = home;

    const { twoFactor } = await api.get('/api/account/two-factor');
    if (twoFactor.total > 0) {
      window.location.replace(home); // already has codes: nothing to show
      return;
    }
    ({ codes } = await api.post('/api/account/two-factor/recovery-codes', {}));
    renderCodes($('codes'), codes);
    show('codes');
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      window.location.replace('/pages/auth/sign-in.html');
      return;
    }
    $('error-message').textContent = error.message;
    show('error');
  }
}

init();