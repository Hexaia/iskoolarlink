// backend/scripts/test-invitation.js
// End-to-end test of invitations and password reset, using the RUNNING
// server (npm run dev in another terminal). Run with:
//   npm run test:invite
// It acts as two separate "browsers": the administrator and the applicant.
// Emails are printed in the SERVER terminal (MAIL_MODE=console); the test
// asks you to copy the links from there.

const {
  ask, askHidden, rl, Browser, check, failureCount, addFailure, extractToken, errorMessage,
} = require('./lib/testClient');

async function main() {
  console.log('\nIskoolarLink invitation + password reset test');
  console.log('(server must be running; emails appear in the SERVER terminal)\n');

  // ---------------- administrator signs in ----------------
  const admin = new Browser();
  await admin.start();
  const adminEmail = await ask('Administrator email: ');
  const adminPassword = await askHidden('Administrator password: ');
  let r = await admin.call('POST', '/api/auth/login', { identifier: adminEmail, password: adminPassword, portal: 'admin' });
  check('Administrator signed in', r.status === 200, errorMessage(r));
  if (r.status !== 200) return;

  // ---------------- guard checks ----------------
  const stranger = new Browser();
  await stranger.start();
  r = await stranger.call('GET', '/api/admin/invitations');
  check('Not signed in: admin list is blocked (401)', r.status === 401);

  // ---------------- admin invites a SAMPLE applicant ----------------
  console.log('\nNow invite a SAMPLE applicant (use a made-up name and an @example.edu email).');
  const firstName = (await ask('  First name [Isabella]: ')) || 'Isabella';
  const lastName = (await ask('  Last name [Reyes]: ')) || 'Reyes';
  const email = (await ask('  Email [isabella.reyes@example.edu]: ')) || 'isabella.reyes@example.edu';

  r = await admin.call('POST', '/api/admin/invitations', { firstName, lastName, email: '' });
  check('Invitation without email is rejected (400)', r.status === 400, JSON.stringify(r.json.error && r.json.error.details));

  r = await admin.call('POST', '/api/admin/invitations', { firstName, middleName: '', lastName, email });
  check('Invitation created (201)', r.status === 201, errorMessage(r));
  if (r.status !== 201) return;
  const invited = r.json.invitation;
  console.log(`        Student ID assigned: ${invited.studentNumber}`);

  r = await admin.call('POST', '/api/admin/invitations', { firstName, lastName, email });
  check('Same email cannot be invited twice (409)', r.status === 409, errorMessage(r));

  r = await admin.call('GET', '/api/admin/invitations');
  check('Applicant appears in the invited list',
    r.status === 200 && r.json.applicants.some((a) => a.userId === invited.userId));

  // ---------------- applicant: invited, can't sign in yet ----------------
  const applicant = new Browser();
  await applicant.start();
  r = await applicant.call('POST', '/api/auth/login', { identifier: invited.studentNumber, password: 'Anything-123!', portal: 'student' });
  check('Invited applicant cannot sign in before accepting (401)', r.status === 401);

  // ---------------- resend: the old link must stop working ----------------
  console.log('\nLook at the SERVER terminal: an invitation email was printed.');
  const firstLink = extractToken(await ask('Paste the invitation link from that email: '));
  r = await admin.call('POST', `/api/admin/invitations/${invited.userId}/resend`);
  check('Invitation resent', r.status === 200, errorMessage(r));
  r = await applicant.call('POST', '/api/auth/invitations/check', { token: firstLink });
  check('The FIRST link no longer works after a resend (400)', r.status === 400);

  console.log('\nA second invitation email was printed in the SERVER terminal.');
  const token = extractToken(await ask('Paste the NEW invitation link: '));
  r = await applicant.call('POST', '/api/auth/invitations/check', { token });
  check('New link is valid and shows the applicant', r.status === 200 && r.json.invitation.studentNumber === invited.studentNumber,
    r.json.invitation && `${r.json.invitation.firstName} ${r.json.invitation.lastName}`);

  // ---------------- applicant accepts ----------------
  r = await applicant.call('POST', '/api/auth/invitations/accept', { token, password: 'weak', confirmPassword: 'weak' });
  check('A weak password is refused (400)', r.status === 400, r.json.error && r.json.error.details && r.json.error.details.password);

  console.log('\nChoose a password for the SAMPLE applicant (12+ chars, upper, lower, number, symbol).');
  const applicantPassword = await askHidden('Applicant password: ');
  r = await applicant.call('POST', '/api/auth/invitations/accept', { token, password: applicantPassword, confirmPassword: applicantPassword });
  check('Invitation accepted, account active', r.status === 200, errorMessage(r) || r.json.message);
  if (r.status !== 200) return;

  r = await applicant.call('POST', '/api/auth/invitations/accept', { token, password: applicantPassword, confirmPassword: applicantPassword });
  check('The same link cannot be used twice (400)', r.status === 400);

  // ---------------- applicant signs in with Student ID ----------------
  r = await applicant.call('POST', '/api/auth/login', { identifier: invited.studentNumber, password: applicantPassword, portal: 'student' });
  check('Applicant signs in with Student ID', r.status === 200, r.json.redirectTo || errorMessage(r));
  r = await applicant.call('GET', '/api/auth/me');
  check('/me shows a student, classification applicant',
    r.status === 200 && r.json.user.role === 'student' && r.json.user.classification === 'applicant');
  r = await applicant.call('GET', '/api/admin/invitations');
  check('Student is blocked from admin routes (403)', r.status === 403);

  // ---------------- forgot / reset password ----------------
  r = await stranger.call('POST', '/api/auth/forgot-password', { email: 'nobody-here@example.edu' });
  const unknownMsg = r.json.message;
  check('Forgot password, unknown email: generic reply', r.status === 200);
  r = await stranger.call('POST', '/api/auth/forgot-password', { email });
  check('Forgot password, real email: SAME generic reply', r.status === 200 && r.json.message === unknownMsg);

  console.log('\nA password reset email was printed in the SERVER terminal.');
  const resetToken = extractToken(await ask('Paste the reset link from that email: '));
  r = await stranger.call('POST', '/api/auth/reset-password/check', { token: resetToken });
  check('Reset link is valid', r.status === 200, r.json.email);

  const newPassword = await askHidden('New password for the SAMPLE applicant: ');
  r = await stranger.call('POST', '/api/auth/reset-password', { token: resetToken, password: newPassword, confirmPassword: newPassword });
  check('Password reset', r.status === 200, errorMessage(r) || r.json.message);

  r = await applicant.call('GET', '/api/auth/me');
  check('The older signed-in session was signed out automatically (401)', r.status === 401, errorMessage(r));

  const fresh = new Browser();
  await fresh.start();
  r = await fresh.call('POST', '/api/auth/login', { identifier: email, password: applicantPassword, portal: 'student' });
  check('OLD password no longer works (401)', r.status === 401);
  r = await fresh.call('POST', '/api/auth/login', { identifier: email, password: newPassword, portal: 'student' });
  check('NEW password works (signed in by email)', r.status === 200, errorMessage(r));

  await fresh.call('POST', '/api/auth/logout');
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
    console.log(failures === 0 ? '\nAll invitation and reset checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });