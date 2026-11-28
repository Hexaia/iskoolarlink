// frontend/js/status-404.js
// On the "page not found" screen: if the visitor is still signed in,
// show who they are and a Sign out button instead of "Go to sign in"
// (the sign-in page would just send a signed-in person back again).

import { api } from '/js/core/api.js';
import { setBusy } from '/js/core/forms.js';

async function init() {
  let user;
  try {
    ({ user } = await api.get('/api/auth/me'));
  } catch {
    return; // not signed in: keep "Go to sign in"
  }

  const info = document.getElementById('signed-in-as');
  info.textContent = `You are signed in as ${user.displayName} (${user.role === 'admin' ? 'Administrator' : 'Student'}).`;
  info.hidden = false;

  document.getElementById('go-sign-in').hidden = true;
  const signOut = document.getElementById('sign-out');
  signOut.hidden = false;
  signOut.addEventListener('click', async () => {
    setBusy(signOut, true, 'Signing out...');
    try {
      const data = await api.post('/api/auth/logout');
      window.location.assign(`${data.redirectTo}?signedout=1`);
    } catch {
      window.location.assign('/pages/auth/sign-in.html');
    }
  });
}

init();