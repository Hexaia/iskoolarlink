// backend/scripts/test-security.js
// Phase 7 security and access-control test, using the RUNNING server
// (npm run dev in another terminal). Run with:
//   node backend/scripts/test-security.js
// It signs in one administrator and one ENROLLED student (for example
// Carlo) and checks that each can reach only what they should. It changes
// nothing in the database except sign-in records in the activity log.

const env = require('../config/env');
const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } =
  require('./lib/testClient');

const BASE = `http://localhost:${env.port}`;

// Read-only pages of data. Every one must refuse the wrong role.
const ADMIN_GETS = [
  '/api/admin/dashboard',
  '/api/admin/users',
  '/api/admin/departments',
  '/api/admin/sections',
  '/api/admin/catalog/subjects',
  '/api/admin/catalog/rooms',
  '/api/admin/applications',
  '/api/admin/documents',
  '/api/admin/students',
  '/api/admin/settings',
  '/api/admin/grades/classes',
];
const STUDENT_GETS = [
  '/api/student/dashboard',
  '/api/student/application',
  '/api/student/profile',
  '/api/student/academic',
  '/api/student/grades',
  '/api/student/registration',
  '/api/account/preferences',
];
// Changes a student must never be able to make (refused before any rule runs).
const ADMIN_POSTS = [
  ['POST', '/api/admin/invitations', { role: 'admin', firstName: 'Mallory', lastName: 'Test', email: 'mallory@example.edu' }],
  ['POST', '/api/admin/students', {}],
  ['PUT', '/api/admin/settings/calendar', {}],
  ['PUT', '/api/admin/grades/classes/1', { entries: [] }],
  ['POST', '/api/admin/applications/1/approve', {}],
];

async function signIn(label, portal) {
  const browser = new Browser();
  await browser.start();
  const identifier = await ask(`${label} email${portal === 'student' ? ' or Student ID' : ''}: `);
  const password = await askHidden(`${label} password: `);
  const r = await browser.call('POST', '/api/auth/login', { identifier, password, portal });
  check(`${label} signed in`, r.status === 200, errorMessage(r));
  return r.status === 200 ? browser : null;
}

async function main() {
  console.log('\nIskoolarLink security and access-control test');
  console.log('(server must be running in another terminal)\n');

  const admin = await signIn('Administrator', 'admin');
  const student = await signIn('Student (enrolled, e.g. Carlo)', 'student');
  if (!admin || !student) return;
  const stranger = new Browser();
  await stranger.start();

  // ---------------- 1. who can read what ----------------
  console.log('\n1. Reading data');
  for (const path of ADMIN_GETS) {
    const [a, s, x] = await Promise.all([admin.call('GET', path), student.call('GET', path), stranger.call('GET', path)]);
    check(`${path}: admin 200, student 403, signed out 401`, a.status === 200 && s.status === 403 && x.status === 401,
      `${a.status} / ${s.status} / ${x.status}`);
  }
  for (const path of STUDENT_GETS) {
    const [a, s, x] = await Promise.all([admin.call('GET', path), student.call('GET', path), stranger.call('GET', path)]);
    check(`${path}: student 200, admin 403, signed out 401`, s.status === 200 && a.status === 403 && x.status === 401,
      `${s.status} / ${a.status} / ${x.status}`);
  }

  // ---------------- 2. a student cannot change admin data ----------------
  console.log('\n2. Changing data');
  for (const [method, path, body] of ADMIN_POSTS) {
    const r = await student.call(method, path, body);
    check(`Student ${method} ${path} is refused (403)`, r.status === 403, `${r.status}`);
  }

  // ---------------- 3. CSRF protection ----------------
  console.log('\n3. Forged requests (CSRF)');
  const savedToken = student.csrfToken;
  student.csrfToken = '';
  let r = await student.call('PATCH', '/api/student/profile', { contactNumber: '+63 917 000 0000' });
  check('A change without the CSRF token is refused (403)', r.status === 403, `${r.status}`);
  student.csrfToken = 'f'.repeat(64);
  r = await student.call('PATCH', '/api/student/profile', { contactNumber: '+63 917 000 0000' });
  check('A change with a wrong CSRF token is refused (403)', r.status === 403, `${r.status}`);
  student.csrfToken = savedToken;

  // ---------------- 4. files belong to their owner ----------------
  console.log('\n4. Private files');
  r = await student.call('GET', '/api/student/application/documents/999999/file');
  check('Student asking for a file id that is not theirs gets "not found" (404)', r.status === 404, `${r.status}`);
  const docs = await admin.call('GET', '/api/admin/documents');
  const me = await student.call('GET', '/api/auth/me');
  const others = (docs.json.documents || []).filter((d) => d.studentNumber !== me.json.user.studentNumber);
  if (others.length) {
    r = await student.call('GET', `/api/student/application/documents/${others[0].id}/file`);
    check("Student cannot open another student's file (404)", r.status === 404, `${r.status}`);
  } else {
    console.log("  (skipped: no other student's files to try)");
  }
  if (docs.json.documents && docs.json.documents.length) {
    r = await student.call('GET', `/api/admin/documents/${docs.json.documents[0].id}/file`);
    check('Student cannot use the registrar file link (403)', r.status === 403, `${r.status}`);
  }
  for (const path of ['/.env', '/backend/.env', '/storage/uploads/', '/backend/app.js', '/database/seed.sql', '/package.json']) {
    const res = await fetch(BASE + path);
    check(`${path} is not served to the public`, res.status === 404, `${res.status}`);
  }
  const traversal = await fetch(`${BASE}/pages/..%2f..%2fbackend%2fapp.js`);
  check('Path tricks (..%2f) do not reach server files', [400, 403, 404].includes(traversal.status), `${traversal.status}`);

  // ---------------- 5. search boxes treat input as text ----------------
  console.log('\n5. Search input');
  for (const text of ["' OR 1=1 --", '%', '_', '"; DROP TABLE users; --']) {
    r = await admin.call('GET', `/api/admin/students?search=${encodeURIComponent(text)}`);
    check(`Student search for ${JSON.stringify(text)} finds nothing and does not break`, r.status === 200 && r.json.total === 0,
      `${r.status}, ${r.json.total} found`);
  }

  // ---------------- 6. sign-in messages and headers ----------------
  console.log('\n6. Sign-in and browser protections');
  const guest = new Browser();
  await guest.start();
  const wrongPassword = await guest.call('POST', '/api/auth/login', { identifier: me.json.user.email, password: 'definitely-not-it-1', portal: 'student' });
  const noAccount = await guest.call('POST', '/api/auth/login', { identifier: 'nobody-here@example.edu', password: 'definitely-not-it-1', portal: 'student' });
  check('Wrong password and unknown email get the SAME message', wrongPassword.status === 401 && noAccount.status === 401
    && errorMessage(wrongPassword) === errorMessage(noAccount), `${wrongPassword.status} / ${noAccount.status}`);
  const wrongTab = await guest.call('POST', '/api/auth/login', { identifier: me.json.user.email, password: 'definitely-not-it-1', portal: 'admin' });
  check('A student account cannot sign in on the Administrator tab', wrongTab.status === 401, `${wrongTab.status}`);

  const page = await fetch(`${BASE}/pages/auth/sign-in.html`);
  const h = (name) => page.headers.get(name) || '';
  check('Pages send X-Content-Type-Options: nosniff', h('x-content-type-options') === 'nosniff');
  check('Pages send a Content-Security-Policy', h('content-security-policy').includes("default-src 'self'"));
  check('Pages cannot be put inside another site (anti-clickjacking)',
    /SAMEORIGIN|DENY/i.test(h('x-frame-options')) || h('content-security-policy').includes('frame-ancestors'));
  check('The server does not announce it runs Express', !h('x-powered-by'));

  const login = await fetch(`${BASE}/api/auth/csrf`);
  const cookies = login.headers.getSetCookie ? login.headers.getSetCookie().join(' ; ') : '';
  if (cookies.includes('iskoolarlink.sid')) {
    check('Session cookie is HttpOnly (page scripts cannot read it)', /HttpOnly/i.test(cookies));
    check('Session cookie is SameSite=Lax', /SameSite=Lax/i.test(cookies));
  } else {
    console.log('  (cookie flags checked at sign-in instead: no cookie for an anonymous visit)');
  }

  // ---------------- 7. signing out ends the session ----------------
  console.log('\n7. Signing out');
  await student.call('POST', '/api/auth/logout');
  r = await student.call('GET', '/api/student/profile');
  check('After sign-out the old session no longer works (401)', r.status === 401, `${r.status}`);
  await admin.call('POST', '/api/auth/logout');
}

main()
  .catch((e) => {
    console.error('\nCould not run the test:', e.cause ? e.cause.code : e.message);
    console.error('Is the server running in another terminal (npm run dev)?\n');
    addFailure();
  })
  .finally(() => {
    const failures = failureCount();
    console.log(failures === 0 ? '\nAll security checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });