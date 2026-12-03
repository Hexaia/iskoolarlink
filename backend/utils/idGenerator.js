// backend/utils/idGenerator.js
// Produces sequential numbers safely, even when two requests arrive at
// the same moment:
//   student numbers      2026-00001, 2026-00002, ...
//   application refs     ENR-2026-0001, ENR-2026-0002, ...
// It must be called with a TRANSACTION connection (from withTransaction).

/**
 * Adds 1 to the counter and returns the new value, in one atomic step.
 * MariaDB's LAST_INSERT_ID(expr) trick remembers the new value for this
 * connection only, so no other request can receive the same number.
 */
async function nextCounterValue(conn, counterName, year) {
  await conn.query(
    `INSERT INTO id_counters (counter_name, counter_year, last_value)
     VALUES (?, ?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE last_value = LAST_INSERT_ID(last_value + 1)`,
    [counterName, year]
  );
  const [[row]] = await conn.query('SELECT LAST_INSERT_ID() AS value');
  return Number(row.value);
}

/** The year used in new numbers: the first year of the current term. */
async function currentNumberYear(conn) {
  const [[term]] = await conn.query(
    'SELECT academic_year FROM academic_terms WHERE is_current = 1 LIMIT 1'
  );
  return term ? Number(term.academic_year.slice(0, 4)) : new Date().getFullYear();
}

/** Next free student number, e.g. "2026-00143". */
async function nextStudentNumber(conn) {
  const year = await currentNumberYear(conn);
  // Loop in case the number is already used: typed by hand, or belonging
  // to someone in the Registrar's official student records.
  for (;;) {
    const value = await nextCounterValue(conn, 'student_number', year);
    const candidate = `${year}-${String(value).padStart(5, '0')}`;
    const [taken] = await conn.query(
      `SELECT 1 FROM students WHERE student_number = ?
       UNION ALL SELECT 1 FROM official_student_records WHERE student_number = ?`,
      [candidate, candidate]
    );
    if (taken.length === 0) return candidate;
  }
}

/** Next application reference, e.g. "ENR-2026-0142" (used in Phase 5). */
async function nextApplicationReference(conn) {
  const year = await currentNumberYear(conn);
  const value = await nextCounterValue(conn, 'application_ref', year);
  return `ENR-${year}-${String(value).padStart(4, '0')}`;
}

module.exports = { nextStudentNumber, nextApplicationReference };