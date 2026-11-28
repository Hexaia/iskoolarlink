// backend/config/db.js
// Creates ONE shared "connection pool" to MariaDB.
// A pool keeps a few open connections ready and lends one to each query,
// which is faster and safer than opening a new connection every time.

const mysql = require('mysql2/promise');
const env = require('./env');

const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.name,
  charset: 'utf8mb4',
  timezone: env.db.timezone, // how JS Date values are converted
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  // Security: one SQL statement per query. Stops "; DROP TABLE ..." tricks.
  multipleStatements: false,
  // DECIMAL values (grades, units) stay as exact strings like "1.25"
  // instead of floating-point numbers, so no rounding surprises.
  decimalNumbers: false,
});

// Every new connection uses Philippine time for NOW() and
// DEFAULT CURRENT_TIMESTAMP, matching the schema.
pool.on('connection', (connection) => {
  connection.query('SET time_zone = ?', [env.db.timezone]);
});

/**
 * Runs a quick query to prove the database is reachable.
 * Returns { version, database } or throws an error.
 */
async function testConnection() {
  const [rows] = await pool.query(
    'SELECT VERSION() AS version, DATABASE() AS database_name'
  );
  return { version: rows[0].version, database: rows[0].database_name };
}

/**
 * Runs `work(connection)` inside a database transaction.
 * If work() finishes, everything is saved (COMMIT).
 * If it throws an error, every change is undone (ROLLBACK).
 * Used from Phase 3 onward for multi-table operations.
 *
 * connection.afterCommit(fn) lets code inside the transaction schedule
 * something (such as sending an email) that must happen ONLY if the
 * changes are really saved. Those tasks run after COMMIT; a failing task
 * is logged and never undoes the saved changes.
 */
async function withTransaction(work) {
  const connection = await pool.getConnection();
  const afterCommit = [];
  connection.afterCommit = (task) => afterCommit.push(task);
  let result;
  try {
    await connection.beginTransaction();
    result = await work(connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    delete connection.afterCommit;
    connection.release();
  }
  for (const task of afterCommit) {
    try {
      await task();
    } catch (error) {
      console.error('A follow-up task after saving failed:', error.message);
    }
  }
  return result;
}

module.exports = { pool, testConnection, withTransaction };