// backend/scripts/test-db.js
// Stand-alone database test. Run with:  npm run db:test
// Prints the MariaDB version, counts the tables and seed rows, and
// checks the grade transmutation table. Exits with code 1 on failure.

const { pool, testConnection } = require('../config/db');

const EXPECTED = [
  ['departments', 4],
  ['programs', 8],
  ['academic_terms', 2],
  ['document_requirements', 5],
  ['system_settings', 24],
  ['grade_scales', 1],
  ['grade_transmutation_ranges', 11],
  ['grade_special_statuses', 2],
  ['id_counters', 2],
];

async function main() {
  let failures = 0;
  const pass = (msg) => console.log(`  PASS  ${msg}`);
  const fail = (msg) => {
    failures += 1;
    console.log(`  FAIL  ${msg}`);
  };

  console.log('\nIskoolarLink database test\n');

  const info = await testConnection();
  pass(`Connected to "${info.database}" (MariaDB ${info.version})`);

  const [[{ tables }]] = await pool.query(
    `SELECT COUNT(*) AS tables FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
  );
  Number(tables) === 35
    ? pass('35 tables exist')
    : fail(`Expected 35 tables, found ${tables}`);

  for (const [table, expected] of EXPECTED) {
    // Table names come from the fixed list above, never from user input.
    const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
    Number(n) === expected
      ? pass(`${table}: ${n} rows`)
      : fail(`${table}: expected ${expected} rows, found ${n}`);
  }

  // Check the conversion rule on sample percentages (parameterized query).
  const samples = [
    ['100.00', '1.00'], ['96.70', '1.00'], ['96.60', '1.25'], ['85.00', '2.00'],
    ['70.00', '3.00'], ['69.90', '4.00'], ['49.99', '5.00'], ['0.00', '5.00'],
  ];
  for (const [percentage, expectedGrade] of samples) {
    const [rows] = await pool.query(
      `SELECT r.numerical_grade
         FROM grade_transmutation_ranges r
         JOIN grade_scales s ON s.id = r.scale_id AND s.is_active = 1
        WHERE r.min_percentage <= ?
        ORDER BY r.min_percentage DESC
        LIMIT 1`,
      [percentage]
    );
    const grade = rows[0] && rows[0].numerical_grade;
    grade === expectedGrade
      ? pass(`${percentage}% -> ${grade}`)
      : fail(`${percentage}% -> expected ${expectedGrade}, got ${grade}`);
  }

  console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
  return failures;
}

main()
  .then((failures) => pool.end().then(() => process.exit(failures ? 1 : 0)))
  .catch(async (error) => {
    console.error('\n  FAIL  Could not run the test:', error.code || error.message);
    console.error('        Is MySQL started in XAMPP, and are the .env values correct?\n');
    await pool.end().catch(() => {});
    process.exit(1);
  });