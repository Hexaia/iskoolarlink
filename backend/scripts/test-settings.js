// backend/scripts/test-settings.js
// End-to-end test of Institution settings and "Update password", using
// the RUNNING server (npm run dev in another terminal). Run with:
//   node backend/scripts/test-settings.js
// Every setting it changes is put back the way it was. It does NOT
// change your password: it only checks that wrong input is refused.

const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } =
  require('./lib/testClient');

async function main() {
  console.log('\nIskoolarLink Settings test');
  console.log('(server must be running in another terminal)\n');

  const admin = new Browser();
  await admin.start();
  const adminEmail = await ask('Administrator email: ');
  const adminPassword = await askHidden('Administrator password: ');
  let r = await admin.call('POST', '/api/auth/login', { identifier: adminEmail, password: adminPassword, portal: 'admin' });
  check('Administrator signed in', r.status === 200, errorMessage(r));
  if (r.status !== 200) return;

  const stranger = new Browser();
  await stranger.start();
  r = await stranger.call('GET', '/api/admin/settings');
  check('Not signed in: settings are blocked (401)', r.status === 401);

  // ---------------- read ----------------
  r = await admin.call('GET', '/api/admin/settings');
  check('Settings load', r.status === 200 && r.json.currentTerm && r.json.yearOptions.length > 0,
    r.json.currentTerm && r.json.currentTerm.label);
  if (r.status !== 200 || !r.json.currentTerm) return;
  const original = r.json;
  const cur = original.currentTerm;
  const calendar = {
    academicYear: cur.academicYear,
    semester: cur.semester,
    enrollmentOpens: cur.enrollmentOpens || '',
    enrollmentCloses: cur.enrollmentCloses || '',
    enrollmentStatus: cur.enrollmentStatus,
    defaultSectionCapacity: original.defaultSectionCapacity,
  };

  // ---------------- academic calendar ----------------
  r = await admin.call('PUT', '/api/admin/settings/calendar',
    { ...calendar, enrollmentOpens: '2026-11-30', enrollmentCloses: '2026-11-10' });
  check('Closing date before opening date is refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.enrollmentCloses, errorMessage(r));

  r = await admin.call('PUT', '/api/admin/settings/calendar',
    { ...calendar, enrollmentOpens: '', enrollmentCloses: '', enrollmentStatus: 'open' });
  check('Opening enrollment without dates is refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.enrollmentStatus);

  r = await admin.call('PUT', '/api/admin/settings/calendar', { ...calendar, defaultSectionCapacity: 0 });
  check('Capacity 0 is refused (400)', r.status === 400);

  r = await admin.call('PUT', '/api/admin/settings/calendar', { ...calendar, academicYear: '2026-2030' });
  check('A malformed academic year is refused (400)', r.status === 400);

  r = await admin.call('PUT', '/api/admin/settings/calendar', calendar);
  check('Saving the same calendar works and keeps the term', r.status === 200 && r.json.switched === false,
    r.json.label);

  // Switch to another existing term and straight back.
  const other = original.terms.find((t) => !t.isCurrent);
  if (other) {
    r = await admin.call('PUT', '/api/admin/settings/calendar', {
      academicYear: other.academicYear, semester: other.semester,
      enrollmentOpens: other.enrollmentOpens || '', enrollmentCloses: other.enrollmentCloses || '',
      enrollmentStatus: other.enrollmentStatus, defaultSectionCapacity: calendar.defaultSectionCapacity,
    });
    check('Switching the current term works', r.status === 200 && r.json.switched === true, r.json.label);
    r = await admin.call('GET', '/api/portal/context');
    check('The header now shows the other term', r.status === 200 && r.json.term && r.json.term.label === other.label);

    r = await admin.call('PUT', '/api/admin/settings/calendar', calendar);
    check('Switched back to the original term', r.status === 200 && r.json.switched === true, r.json.label);
  } else {
    console.log('  (skipped term switching: there is only one term)');
  }

  // ---------------- notifications ----------------
  r = await admin.call('PUT', '/api/admin/settings/notifications',
    { notifyAdminsNewApplication: 'yes', notifyStudentsStatusChange: true });
  check('Notification switches must be true or false (400)', r.status === 400);

  r = await admin.call('PUT', '/api/admin/settings/notifications', {
    notifyAdminsNewApplication: !original.notifications.notifyAdminsNewApplication,
    notifyStudentsStatusChange: !original.notifications.notifyStudentsStatusChange,
  });
  r = await admin.call('GET', '/api/admin/settings');
  check('Notification switches saved', r.json.notifications.notifyAdminsNewApplication
    === !original.notifications.notifyAdminsNewApplication);
  r = await admin.call('PUT', '/api/admin/settings/notifications', original.notifications);
  check('Notification switches put back', r.status === 200);

  // ---------------- institution details ----------------
  r = await admin.call('PUT', '/api/admin/settings/institution', { ...original.institution, registrarEmail: 'not-an-email' });
  check('An invalid registrar email is refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.registrarEmail);
  r = await admin.call('PUT', '/api/admin/settings/institution', original.institution);
  check('Saving the same details changes nothing', r.status === 200 && r.json.changed.length === 0);

  // ---------------- update password (nothing is really changed) ----------------
  r = await admin.call('POST', '/api/account/password',
    { currentPassword: 'definitely-wrong-1', password: 'An0ther-Long-Pass!', confirmPassword: 'An0ther-Long-Pass!' });
  check('Wrong current password is refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.currentPassword);

  r = await admin.call('POST', '/api/account/password',
    { currentPassword: adminPassword, password: 'An0ther-Long-Pass!', confirmPassword: 'Different-Pass-22!' });
  check('Passwords that do not match are refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.confirmPassword);

  r = await admin.call('POST', '/api/account/password',
    { currentPassword: adminPassword, password: adminPassword, confirmPassword: adminPassword });
  check('Reusing the current password is refused (400)', r.status === 400
    && r.json.error.details && r.json.error.details.password, errorMessage(r));

  r = await admin.call('GET', '/api/auth/me');
  check('Still signed in (password unchanged)', r.status === 200);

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
    console.log(failures === 0 ? '\nAll Settings checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });