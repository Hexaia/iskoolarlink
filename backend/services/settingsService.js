// backend/services/settingsService.js
// Reads values from the system_settings table and converts them to the
// right type ("40" -> 40, "true" -> true), so other code never has to.

const { pool } = require('../config/db');

function convert(value, type) {
  if (type === 'integer') return Number.parseInt(value, 10);
  if (type === 'boolean') return value === 'true' || value === '1';
  return value;
}

/**
 * Returns one setting, converted to its type.
 * `fallback` is used if the setting is missing from the table.
 */
async function getSetting(key, fallback = null) {
  const [rows] = await pool.query(
    'SELECT setting_value, value_type FROM system_settings WHERE setting_key = ?',
    [key]
  );
  if (rows.length === 0) return fallback;
  return convert(rows[0].setting_value, rows[0].value_type);
}

/**
 * Returns several settings at once as an object:
 *   await getSettings(['login_max_failed_attempts', 'login_lock_minutes'])
 *   -> { login_max_failed_attempts: 5, login_lock_minutes: 15 }
 */
async function getSettings(keys) {
  if (!keys.length) return {};
  const [rows] = await pool.query(
    'SELECT setting_key, setting_value, value_type FROM system_settings WHERE setting_key IN (?)',
    [keys]
  );
  const result = {};
  for (const row of rows) result[row.setting_key] = convert(row.setting_value, row.value_type);
  return result;
}

module.exports = { getSetting, getSettings };