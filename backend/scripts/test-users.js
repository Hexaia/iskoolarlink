// backend/scripts/test-users.js
// End-to-end test of User Management, using the RUNNING server
// (npm run dev in another terminal). Run with:
//   npm run test:users
// It acts as separate "browsers": the administrator, a student, and a
// stranger who is not signed in.

const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } =
  require('./lib/testClient');

const SAMPLE_ADMIN = {
  role: 'admin',
  firstName: 'Jamie',
  lastName: 'Villanueva',
  email: 'jamie.villanueva@example.edu',
  positionTitle: 'Admissions Officer',
};

async function main() {
  console.log('\nIskoolarLink User Management test');
  console.log('(server must be running in another terminal)\n');

  // ---------------- administrator signs in ----------------
  const admin = new Browser();
  await admin.start();
  const adminEmail = await ask('Administrator email: ');
  const adminPassword = await askHidden('Administrator password: ');
  let r = await admin.call('POST', '/api/auth/login', { identifier: adminEmail, password: adminPassword, portal: 'admin' });
  check('Administrator signed in', r.status === 200, errorMessage(r));
  if (r.status !== 200) return;
  r = await admin.call('GET', '/api/auth/me');
  const adminId = r.json.user.id;

  // ---------------- guard ----------------
  const stranger = new Browser();
  await stranger.start();
  r = await stranger.call('GET', '/api/admin/users');
  check('Not signed in: account list is blocked (401)', r.status === 401);

  // ---------------- list, search, filter ----------------
  r = await admin.call('GET', '/api/admin/users');
  check('Account list loads', r.status === 200 && Array.isArray(r.json.accounts),
    r.json.total !== undefined && `${r.json.total} accounts, page ${r.json.page} of ${r.json.pageCount}`);
  const roles = new Set((r.json.accounts || []).map((a) => a.role));
  check('List shows both roles', roles.has('admin') && roles.has('student'));
  check('Password hashes are never sent', !JSON.stringify(r.json).includes('password'));

  r = await admin.call('GET', '/api/admin/users?role=admin');
  check('Filter by role = admin', r.status === 200 && r.json.accounts.every((a) => a.role === 'admin'));

  r = await admin.call('GET', '/api/admin/users?search=2026-0000');
  check('Search by Student ID finds students', r.status === 200 && r.json.accounts.length > 0
    && r.json.accounts.every((a) => a.role === 'student'), `${r.json.total} found`);

  r = await admin.call('GET', '/api/admin/users?search=%25');
  check('Searching for "%" is treated as plain text, not "everything"', r.status === 200 && r.json.total === 0);

  r = await admin.call('GET', '/api/admin/users?role=teacher');
  check('Unknown role is rejected (400)', r.status === 400);

  // ---------------- safety rules ----------------
  r = await admin.call('POST', `/api/admin/users/${adminId}/deactivate`, { reason: 'Testing the safety rule' });
  check('You cannot deactivate your own account (409)', r.status === 409, errorMessage(r));

  // ---------------- invite an administrator ----------------
  r = await admin.call('POST', '/api/admin/invitations', { ...SAMPLE_ADMIN, role: 'teacher' });
  check('A third role is refused (400)', r.status === 400);

  r = await admin.call('POST', '/api/admin/invitations', SAMPLE_ADMIN);
  let sampleAdminId;
  if (r.status === 409) {
    // Already invited on an earlier run: find that account instead.
    const found = await admin.call('GET', `/api/admin/users?search=${encodeURIComponent(SAMPLE_ADMIN.email)}`);
    sampleAdminId = found.json.accounts[0] && found.json.accounts[0].id;
    check('Sample administrator already exists from an earlier run', Boolean(sampleAdminId));
  } else {
    check('Administrator invited (201)', r.status === 201 && r.json.invitation.role === 'admin', errorMessage(r));
    check('Administrators get no Student ID', r.json.invitation && r.json.invitation.studentNumber === null);
    sampleAdminId = r.json.invitation && r.json.invitation.userId;
    console.log('        (An administrator invitation email was printed in the SERVER terminal.)');
  }

  if (sampleAdminId) {
    r = await admin.call('GET', `/api/admin/users/${sampleAdminId}`);
    check('Manage panel data loads', r.status === 200 && r.json.account.role === 'admin'
      && r.json.account.positionTitle === SAMPLE_ADMIN.positionTitle, r.json.invitation && `link: ${r.json.invitation.status}`);
    check('Account history is included', Array.isArray(r.json.history) && r.json.history.length > 0);

    r = await admin.call('POST', `/api/admin/users/${sampleAdminId}/deactivate`, { reason: 'Not active yet' });
    check('An invited account cannot be deactivated (409)', r.status === 409, errorMessage(r));
  }

  // ---------------- deactivate / reactivate a student ----------------
  console.log('\nNow a student account. Press Enter to use Carlo.');
  const studentEmail = (await ask('  Student email [carlo.santos@example.edu]: ')) || 'carlo.santos@example.edu';
  const studentPassword = await askHidden('  That student\'s password (Enter to skip the sign-in checks): ');

  r = await admin.call('GET', `/api/admin/users?search=${encodeURIComponent(studentEmail)}`);
  const student = r.json.accounts && r.json.accounts.find((a) => a.email === studentEmail);
  check('Student found by email', Boolean(student));
  if (!student) return;

  const studentBrowser = new Browser();
  await studentBrowser.start();
  if (studentPassword) {
    r = await studentBrowser.call('POST', '/api/auth/login', { identifier: studentEmail, password: studentPassword, portal: 'student' });
    check('Student signs in', r.status === 200, errorMessage(r));
    r = await studentBrowser.call('GET', '/api/admin/users');
    check('Student is blocked from User Management (403)', r.status === 403);
  }

  r = await admin.call('POST', `/api/admin/users/${student.id}/deactivate`, { reason: 'no' });
  check('A reason that is too short is refused (400)', r.status === 400,
    r.json.error && r.json.error.details && r.json.error.details.reason);

  r = await admin.call('POST', `/api/admin/users/${student.id}/deactivate`, { reason: 'User Management test run' });
  check('Student deactivated', r.status === 200 && r.json.status === 'deactivated', errorMessage(r));

  if (studentPassword) {
    r = await studentBrowser.call('GET', '/api/auth/me');
    check('The student\'s open session is signed out at once (401)', r.status === 401);
    const again = new Browser();
    await again.start();
    r = await again.call('POST', '/api/auth/login', { identifier: studentEmail, password: studentPassword, portal: 'student' });
    check('A deactivated student cannot sign in (403)', r.status === 403, errorMessage(r));
  }

  r = await admin.call('POST', `/api/admin/users/${student.id}/reactivate`, { reason: 'User Management test finished' });
  check('Student reactivated', r.status === 200 && r.json.status === 'active', errorMessage(r));

  if (studentPassword) {
    const back = new Browser();
    await back.start();
    r = await back.call('POST', '/api/auth/login', { identifier: studentEmail, password: studentPassword, portal: 'student' });
    check('After reactivation the student can sign in again', r.status === 200, errorMessage(r));
    await back.call('POST', '/api/auth/logout');
  }

  r = await admin.call('GET', `/api/admin/users/${student.id}`);
  const actions = (r.json.history || []).map((h) => h.action);
  check('Both changes are in the account history', actions.includes('user.deactivated') && actions.includes('user.reactivated'));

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
    console.log(failures === 0 ? '\nAll User Management checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });