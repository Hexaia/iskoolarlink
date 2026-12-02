// backend/scripts/test-2fa.js
// Tests two-factor sign-in step by step against the RUNNING server:
// the password alone opens nothing, wrong codes are counted and the code is
// cancelled after the limit, resending has a cooldown, a correct code signs
// in once, and (optionally) a recovery code works exactly once.
//
// Run:  node backend/scripts/test-2fa.js   (server running: npm run dev)
// Use a TEST account (an @example.edu address prints its codes in the
// server terminal). Restart the server before re-running within 15 minutes:
// the "10 wrong codes per device" limit would otherwise block it.

const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } = require('./lib/testClient');

const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

async function login(identifier, password, portal) {
  const b = new Browser({ autoTwoFactor: false });
  await b.start();
  const r = await b.call('POST', '/api/auth/login', { identifier, password, portal });
  return { b, r };
}

async function main() {
  console.log('\nIskoolarLink two-factor (2FA) test');
  console.log('(server must be running; codes appear in the SERVER terminal)\n');

  const portalAnswer = (await ask('Test account type, admin or student [student]: ')).toLowerCase();
  const portal = portalAnswer === 'admin' ? 'admin' : 'student';
  const identifier = await ask(`${portal === 'admin' ? 'Administrator email' : 'Student email or Student ID'}: `);
  const password = await askHidden('Password: ');
  console.log('');

  // ---------- step 1: password ----------
  const { b, r: first } = await login(identifier, password, portal);
  check('Correct password -> code required (200)', first.status === 200 && first.json.twoFactorRequired === true,
    errorMessage(first) || (first.json.twoFactor && first.json.twoFactor.maskedEmail));
  if (first.status !== 200) return;
  if (first.json.twoFactor && first.json.twoFactor.notice) {
    console.log(`        Note: ${first.json.twoFactor.notice}`);
  }

  let r = await b.call('GET', '/api/auth/me');
  check('Half-signed-in: /me refused (401)', r.status === 401);
  r = await b.call('GET', portal === 'admin' ? '/api/admin/users' : '/api/student/application');
  check('Half-signed-in: protected data refused (401)', r.status === 401);
  r = await b.call('GET', '/api/auth/2fa/status');
  check('Code page shows only a masked email', r.status === 200 && /\*/.test(r.json.maskedEmail || ''), r.json.maskedEmail);

  // ---------- resend cooldown ----------
  r = await b.call('POST', '/api/auth/2fa/resend', {});
  const cooldown = r.json.error && r.json.error.details && r.json.error.details.retryAfterSeconds;
  check('Resend right away is refused (429 + seconds to wait)', r.status === 429 && cooldown > 0, errorMessage(r));

  // ---------- wrong codes and the attempt limit ----------
  r = await b.call('POST', '/api/auth/2fa/verify', { code: '12ab' });
  check('A code that is not 6 digits is refused (400)', r.status === 400);

  let lastWrong;
  for (let i = 1; i <= 5; i += 1) {
    lastWrong = await b.call('POST', '/api/auth/2fa/verify', { code: '000000' });
    if (i === 1) {
      const left = lastWrong.json.error && lastWrong.json.error.details && lastWrong.json.error.details.attemptsLeft;
      check('1st wrong code: refused with tries left', lastWrong.status === 400 && left === 4, errorMessage(lastWrong));
    }
  }
  check('5th wrong code: code cancelled (429)', lastWrong.status === 429, errorMessage(lastWrong));
  r = await b.call('POST', '/api/auth/2fa/verify', { code: '111111' });
  check('After cancelling, no code is accepted (410)', r.status === 410, errorMessage(r));

  // ---------- a new code after the cooldown ----------
  console.log(`        Waiting ${Math.max(0, cooldown || 0)} seconds for the resend cooldown...`);
  await wait(Math.max(0, (cooldown || 0)) + 1);
  r = await b.call('POST', '/api/auth/2fa/resend', {});
  check('Resend after the cooldown works (200)', r.status === 200, errorMessage(r) || r.json.maskedEmail);

  const code = await ask('Newest sign-in code from the server terminal: ');
  r = await b.call('POST', '/api/auth/2fa/verify', { code });
  check('Correct code signs in (200)', r.status === 200 && r.json.ok, errorMessage(r));
  r = await b.call('GET', '/api/auth/me');
  check('Now /me works', r.status === 200 && r.json.user, r.json.user && r.json.user.displayName);
  r = await b.call('POST', '/api/auth/2fa/verify', { code });
  check('The code cannot be used a second time (401)', r.status === 401);

  r = await b.call('GET', '/api/account/two-factor');
  check('Settings card data loads', r.status === 200 && r.json.twoFactor, r.json.twoFactor
    && `${r.json.twoFactor.remaining} of ${r.json.twoFactor.total} recovery codes left`);
  const remaining = r.json.twoFactor ? r.json.twoFactor.remaining : 0;
  const total = r.json.twoFactor ? r.json.twoFactor.total : 0;
  if (total > 0) {
    r = await b.call('POST', '/api/account/two-factor/recovery-codes', { password: 'definitely-wrong-1' });
    check('New recovery codes need the right password (400)', r.status === 400, errorMessage(r));
  }
  await b.call('POST', '/api/auth/logout');

  // ---------- recovery code (optional) ----------
  if (remaining > 0) {
    const recovery = await ask('One recovery code of this account to test it (or press Enter to skip): ');
    if (recovery) {
      const second = await login(identifier, password, portal);
      r = await second.b.call('POST', '/api/auth/2fa/recovery', { code: recovery });
      check('A recovery code signs in (200)', r.status === 200, errorMessage(r) || `${r.json.recoveryCodesLeft} left`);
      await second.b.call('POST', '/api/auth/logout');

      const third = await login(identifier, password, portal);
      r = await third.b.call('POST', '/api/auth/2fa/recovery', { code: recovery });
      check('The same recovery code works only once (400)', r.status === 400, errorMessage(r));
      await third.b.call('POST', '/api/auth/logout');
    }
  } else {
    console.log('        (No recovery codes yet: sign in once in the browser to create them, then re-run.)');
  }
}

main()
  .then(() => {
    console.log(failureCount() === 0 ? '\nAll two-factor checks passed.\n' : `\n${failureCount()} check(s) failed.\n`);
  })
  .catch((e) => {
    console.error('\nCould not run the test:', e.cause ? e.cause.code : e.message);
    console.error('Is the server running in another terminal (npm run dev)?\n');
    addFailure();
  })
  .finally(() => {
    rl.close();
    process.exitCode = failureCount() ? 1 : 0;
  });