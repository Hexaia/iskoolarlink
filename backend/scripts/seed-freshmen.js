// backend/scripts/seed-freshmen.js
// Creates SAMPLE freshman accounts from an admission-records CSV, for
// testing and the defense. Each row is set up the same way as approving
// a freshman sign-up: admission record + active student account +
// applicant student record (1st year, new, control number, no student
// number yet).
//
// Run from the iskoolarlink folder:
//   node backend\scripts\seed-freshmen.js <csv file> [first control number]
// Example:
//   node backend\scripts\seed-freshmen.js database\sample-records\admission-records-30.csv CN-2026-90031
//
// CSV columns: control_number,last_name,first_name,middle_name,email,birth_date,program,academic_year,exam_result
//
// Safety:
//   - the password is typed when the script runs (hidden); it is never
//     written in this file or printed. Only the bcrypt hash is saved.
//   - only @example.edu emails are accepted (sample people, never real ones)
//   - a row whose email or control number already has an account is skipped
//   - everything is saved together: if one row fails, nothing is saved
//   - the CSV file is only read, never changed

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { pool, withTransaction } = require('../config/db');
const { hashPassword } = require('../utils/passwords');
const { checkPasswordStrength, normalizeEmail } = require('../utils/security');
const { logAudit } = require('../utils/audit');

const COLUMNS = ['control_number', 'last_name', 'first_name', 'middle_name', 'email', 'birth_date', 'program', 'academic_year', 'exam_result'];

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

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
rl._writeToOutput = function writeToOutput(text) {
  if (!rl.stdoutMuted) rl.output.write(text);
};

/** Splits one CSV line into fields ("quoted, values" are allowed). */
function splitCsvLine(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { fields.push(current); current = ''; }
    else current += ch;
  }
  fields.push(current);
  return fields.map((f) => f.trim());
}

/** Reads the CSV into rows, checking every value. Throws on the first problem. */
function readRows(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  if (COLUMNS.some((c, i) => header[i] !== c)) {
    throw new Error(`The first line of the CSV must be:\n  ${COLUMNS.join(',')}`);
  }

  return lines.slice(1).map((line, index) => {
    const lineNo = index + 2;
    const values = splitCsvLine(line);
    const row = Object.fromEntries(COLUMNS.map((c, i) => [c, values[i] || '']));
    const problem = (msg) => new Error(`Line ${lineNo} (${row.control_number || 'no control number'}): ${msg}`);

    row.email = normalizeEmail(row.email);
    row.program = row.program.toUpperCase();
    if (!/^[A-Z0-9-]{3,30}$/.test(row.control_number)) throw problem('the control number is missing or not valid.');
    if (!row.first_name || !row.last_name) throw problem('first and last name are required.');
    if (!/^[^\s@]+@example\.edu$/.test(row.email)) throw problem('only made-up @example.edu emails are allowed in sample data.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.birth_date)) throw problem('birth_date must look like 2006-03-14.');
    if (!/^\d{4}-\d{4}$/.test(row.academic_year)) throw problem('academic_year must look like 2026-2027.');
    if (row.exam_result.toLowerCase() !== 'passed') throw problem('only freshmen who passed can get an account.');
    row.lineNo = lineNo;
    return row;
  });
}

async function main() {
  const [file, startAt] = process.argv.slice(2);
  if (!file) {
    throw new Error('Give the CSV file, for example:\n  node backend\\scripts\\seed-freshmen.js database\\sample-records\\admission-records-30.csv CN-2026-90031');
  }

  let rows = readRows(path.resolve(file));
  if (startAt) {
    const index = rows.findIndex((r) => r.control_number.toUpperCase() === startAt.trim().toUpperCase());
    if (index === -1) throw new Error(`Control number ${startAt} is not in the CSV.`);
    rows = rows.slice(index);
  }
  if (rows.length === 0) throw new Error('The CSV has no rows to add.');

  console.log(`\nSample freshmen: ${rows.length} row(s), ${rows[0].control_number} to ${rows[rows.length - 1].control_number}`);
  console.log('\nType ONE password for all of these sample accounts.');
  console.log('Password rules: 12+ characters, uppercase, lowercase, number, symbol.');
  console.log('(Nothing will appear on screen while you type. That is normal.)\n');

  const password = await askHidden('Password: ');
  const generalProblems = checkPasswordStrength(password);
  if (generalProblems.length) throw new Error(`Password not accepted: ${generalProblems.join(' ')}`);
  for (const row of rows) {
    const problems = checkPasswordStrength(password, { email: row.email, name: `${row.first_name} ${row.last_name}` });
    if (problems.length) throw new Error(`Password not accepted for ${row.first_name} ${row.last_name}: ${problems.join(' ')}`);
  }
  const confirm = await askHidden('Confirm password: ');
  if (confirm !== password) throw new Error('The two passwords do not match. Nothing was saved.');

  // Program codes -> ids (and their departments).
  const [programs] = await pool.query('SELECT id, code, department_id FROM programs');
  const programByCode = new Map(programs.map((p) => [p.code.toUpperCase(), p]));
  for (const row of rows) {
    if (!programByCode.has(row.program)) throw new Error(`Line ${row.lineNo}: there is no program "${row.program}".`);
  }

  console.log('\nHashing passwords with bcrypt (a few seconds)...');
  for (const row of rows) row.passwordHash = await hashPassword(password);

  const created = [];
  const skipped = [];
  await withTransaction(async (conn) => {
    for (const row of rows) {
      const name = `${row.first_name} ${row.last_name}`;
      const [[emailTaken]] = await conn.query('SELECT id FROM users WHERE email = ?', [row.email]);
      const [[numberTaken]] = await conn.query(
        'SELECT id FROM students WHERE admission_number = ? OR student_number = ?', [row.control_number, row.control_number]
      );
      if (emailTaken || numberTaken) {
        skipped.push(`${row.control_number} ${name} (${emailTaken ? 'email' : 'control number'} already has an account)`);
        continue;
      }

      const program = programByCode.get(row.program);

      // The admission record, unless it was already imported.
      const [[admission]] = await conn.query(
        'SELECT id FROM admission_records WHERE admission_number = ?', [row.control_number]
      );
      if (!admission) {
        await conn.query(
          `INSERT INTO admission_records
             (admission_number, last_name, first_name, middle_name, birth_date, program_id, academic_year, exam_result, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'passed', 'import')`,
          [row.control_number, row.last_name, row.first_name, row.middle_name || null, row.birth_date,
            program.id, row.academic_year]
        );
      }

      // Same as approving a freshman sign-up.
      const [user] = await conn.query(
        `INSERT INTO users (role, email, password_hash, status, display_name, password_changed_at)
         VALUES ('student', ?, ?, 'active', ?, NOW())`,
        [row.email, row.passwordHash, name]
      );
      await conn.query(
        `INSERT INTO students (user_id, student_number, admission_number, classification, first_name, middle_name,
                               last_name, birth_date, department_id, program_id, year_level, student_type)
         VALUES (?, NULL, ?, 'applicant', ?, ?, ?, ?, ?, ?, 1, 'new')`,
        [user.insertId, row.control_number, row.first_name, row.middle_name || null, row.last_name,
          row.birth_date, program.department_id, program.id]
      );
      created.push(`${row.control_number} ${name} <${row.email}> ${row.program}`);
    }

    if (created.length) {
      await logAudit({
        actorUserId: null,
        action: 'user.sample_freshmen_created',
        entityType: 'user',
        entityId: null,
        summary: `Created ${created.length} sample freshman account${created.length === 1 ? '' : 's'} (terminal)`,
        details: { from: rows[0].control_number, to: rows[rows.length - 1].control_number, count: created.length },
      }, conn);
    }
  });

  console.log(`\nCreated ${created.length}:`);
  created.forEach((line) => console.log(`  + ${line}`));
  if (skipped.length) {
    console.log(`\nSkipped ${skipped.length}:`);
    skipped.forEach((line) => console.log(`  - ${line}`));
  }
  console.log('\nThey sign in on the Student tab with their email or control number and the password you typed.\n');
}

main()
  .catch((error) => {
    console.error(`\nNothing was saved: ${error.message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await pool.end().catch(() => {});
  });