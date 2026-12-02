// backend/scripts/test-auth.js
// Tests sign-in and sign-out against the RUNNING server, the same way
// a browser would (cookie + CSRF token). Run with:  npm run test:auth
// The server must already be running in another terminal (npm run dev).

const readline = require('readline');
const env = require('../config/env');

const BASE = `http://localhost:${env.port}`;
let cookie = ''; // our tiny "browser cookie jar"
let csrfToken = '';

// ---------- terminal questions (password hidden) ----------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));
function askHidden(q) {
  return new Promise((resolve) => {
    process.stdout.write(q);
    rl.stdoutMuted = true;
    rl.question('', (a) => {
      rl.stdoutMuted = false;
      process.stdout.write('\n');
      resolve(a);
    });
  });
}
rl._writeToOutput = function writeToOutput(text) {
  if (!rl.stdoutMuted) rl.output.write(text);
};

// ---------- a fetch that keeps the session cookie ----------
async function call(method, path, bodyData) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (bodyData) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const res = await fetch(BASE + path, {
    method,
    headers,
    body: bodyData ? JSON.stringify(bodyData) : undefined,
  });
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookies) {
    if (c.startsWith('iskoolarlink.sid=')) cookie = c.split(';')[0];
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

let failures = 0;
function check(label, condition, info) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${label}${info ? `  (${info})` : ''}`);
  if (!condition) failures += 1;
}

async function main() {
  console.log('\nIskoolarLink sign-in test (server must be running)\n');
  const email = await ask('Administrator email: ');
  const password = await askHidden('Administrator password: ');
  console.log('');

  let r = await call('GET', '/api/auth/csrf');
  csrfToken = r.json.csrfToken;
  check('Got a CSRF token', r.status === 200 && csrfToken && csrfToken.length === 64);

  r = await call('POST', '/api/auth/login', { identifier: '', password: '', portal: 'admin' });
  check('Empty form is rejected with field messages', r.status === 400 && r.json.error && r.json.error.details,
    JSON.stringify(r.json.error && r.json.error.details));

  r = await call('POST', '/api/auth/login', { identifier: email, password: 'Definitely-Wrong-123!', portal: 'admin' });
  check('Wrong password is rejected (401)', r.status === 401, r.json.error && r.json.error.message);

  r = await call('POST', '/api/auth/login', { identifier: email, password, portal: 'student' });
  check('Admin account cannot sign in on the Student tab (401)', r.status === 401);

    // Step 1: the right password only starts the two-factor step.
  r = await call('POST', '/api/auth/login', { identifier: email, password, portal: 'admin' });
  check('Correct password asks for the emailed code (200)', r.status === 200 && r.json.twoFactorRequired === true,
    r.json.error ? r.json.error.message : r.json.twoFactor && r.json.twoFactor.maskedEmail);
  check('Reply sends the browser to the code page', String(r.json.redirectTo).startsWith('/pages/auth/verify.html'), r.json.redirectTo);
  const oldToken = csrfToken;
  csrfToken = r.json.csrfToken || csrfToken;
  check('A new CSRF token was issued after the password step', csrfToken && csrfToken !== oldToken);

  let gate = await call('GET', '/api/auth/me');
  check('The password alone does NOT sign in (/me is 401)', gate.status === 401);
  gate = await call('GET', '/api/admin/users');
  check('Admin pages stay closed before the code (401)', gate.status === 401);

  r = await call('POST', '/api/auth/2fa/verify', { code: '000000' });
  check('A wrong code is refused (400) and the tries left are shown', r.status === 400,
    r.json.error && r.json.error.message);

  // Step 2: the code from the email (printed in the server terminal).
  let code = await ask('Sign-in code from the server terminal (or inbox): ');
  r = await call('POST', '/api/auth/2fa/verify', { code });
  if (r.status === 400) {
    console.log(`        ${r.json.error && r.json.error.message}`);
    code = await ask('Try the code again: ');
    r = await call('POST', '/api/auth/2fa/verify', { code });
  }
  check('Correct code signs in (200)', r.status === 200 && r.json.ok, r.json.error && r.json.error.message);
  check('Reply says where to go next', ['/pages/admin/dashboard.html', '/pages/auth/recovery-codes.html'].includes(r.json.redirectTo),
    r.json.redirectTo);
  const pendingToken = csrfToken;
  csrfToken = r.json.csrfToken || csrfToken;
  check('Another new CSRF token was issued after sign-in', csrfToken && csrfToken !== pendingToken);

  const reuse = await call('POST', '/api/auth/2fa/verify', { code });
  check('The same code cannot be used again (no pending sign-in, 401)', reuse.status === 401);

  r = await call('GET', '/api/auth/me');
  check('/me shows the signed-in administrator', r.status === 200 && r.json.user && r.json.user.role === 'admin',
    r.json.user && `${r.json.user.displayName}, ${r.json.user.role}`);

  r = await call('POST', '/api/auth/logout');
  check('Sign-out works', r.status === 200 && r.json.ok);

  r = await call('GET', '/api/auth/me');
  check('After sign-out, /me says "please sign in" (401)', r.status === 401);

  console.log(failures === 0 ? '\nAll sign-in checks passed.\n' : `\n${failures} check(s) failed.\n`);
}

main()
  .catch((e) => {
    console.error('\nCould not run the test:', e.cause ? e.cause.code : e.message);
    console.error('Is the server running in another terminal (npm run dev)?\n');
    failures += 1;
  })
  .finally(() => {
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });