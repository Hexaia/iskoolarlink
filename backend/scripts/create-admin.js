// backend/scripts/create-admin.js
// Creates an administrator account from the terminal.
// Run with:  npm run create-admin
// The password is typed hidden, checked against the password rules,
// hashed with bcrypt, and only the hash is saved.

const readline = require('readline');
const { pool } = require('../config/db');
const { hashPassword } = require('../utils/passwords');
const { checkPasswordStrength, normalizeEmail } = require('../utils/security');
const { logAudit } = require('../utils/audit');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

/** Asks a question and returns the answer. */
function ask(question) {
  return new Promise((resolve) => rl.question(question, (answer) => resolve(answer.trim())));
}

/** Asks a question but hides what is typed (shows nothing). */
function askHidden(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    rl.stdoutMuted = true;
    rl.question('', (answer) => {
      rl.stdoutMuted = false;
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}
// While muted, swallow everything readline tries to echo.
rl._writeToOutput = function writeToOutput(text) {
  if (!rl.stdoutMuted) rl.output.write(text);
};

async function main() {
  console.log('\nCreate an IskoolarLink administrator account\n');

  const displayName = await ask('Full name (e.g. Alex Morgan): ');
  if (displayName.length < 2) throw new Error('A full name is required.');

  const positionTitle = (await ask('Position title (e.g. Registrar) [Registrar]: ')) || 'Registrar';

  const email = normalizeEmail(await ask('Email address: '));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address is not valid.');

  const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  if (existing.length > 0) throw new Error(`An account with ${email} already exists.`);

  console.log('\nPassword rules: 12+ characters, uppercase, lowercase, number, symbol.');
  console.log('(Nothing will appear on screen while you type. That is normal.)\n');

  let password;
  for (;;) {
    password = await askHidden('Password: ');
    const problems = checkPasswordStrength(password, { email, name: displayName });
    if (problems.length === 0) break;
    console.log(`  Not accepted: ${problems.join(' ')}\n`);
  }
  const confirm = await askHidden('Confirm password: ');
  if (confirm !== password) throw new Error('The two passwords do not match. Nothing was saved.');

  console.log('\nHashing password with bcrypt...');
  const passwordHash = await hashPassword(password);

  const [result] = await pool.query(
    `INSERT INTO users
       (role, email, password_hash, status, display_name, position_title, password_changed_at)
     VALUES ('admin', ?, ?, 'active', ?, ?, NOW())`,
    [email, passwordHash, displayName, positionTitle]
  );

  await logAudit({
    actorUserId: null,
    action: 'user.admin_created',
    entityType: 'user',
    entityId: result.insertId,
    summary: `Administrator account created for ${displayName} (terminal)`,
  });

  console.log(`\nDone. Administrator #${result.insertId} created: ${displayName} <${email}>`);
  console.log('You can sign in with this email once the sign-in page is ready.\n');
}

main()
  .catch((error) => {
    console.error(`\nNot created: ${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await pool.end().catch(() => {});
  });