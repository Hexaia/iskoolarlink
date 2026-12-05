// backend/utils/normalize.js
// One place for "accept it loosely, store it tidy" (revision 6).
// The browser tidies the same fields as you type (frontend/js/core/fields.js),
// but the server always does it again: CSV files, grid pastes and other
// devices go through here too.
//
//   squashSpaces('Maria   Sheila ')     -> 'Maria Sheila'
//   normalizeStudentNumber('202600142') -> '2026-00142'
//   normalizePhone('09171234567')       -> '+63 917 123 4567'
//   normalizePhone('(046) 123 4567', { landline: true }) -> '+63 46 123 4567'

/** Trims and turns every run of spaces into one space. Never changes letters. */
function squashSpaces(value) {
  return String(value === null || value === undefined ? '' : value).trim().replace(/\s+/g, ' ');
}

/** "202600142", "2026 00142", "2026-00142" -> "2026-00142". Anything else is returned tidied. */
function normalizeStudentNumber(value) {
  const text = squashSpaces(value);
  const digits = text.replace(/[\s-]/g, '');
  return /^\d{9}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4)}` : text.toUpperCase();
}

/**
 * Philippine phone numbers in one style: "+63 917 123 4567".
 * Accepts 09171234567, 0917-123-4567, +63 917 123 4567, 639171234567,
 * 9171234567. With { landline: true } also landlines:
 * (02) 8123 4567 -> +63 2 8123 4567, (046) 123 4567 -> +63 46 123 4567.
 * Returns null when it is not a valid number.
 */
function normalizePhone(value, { landline = false } = {}) {
  const raw = squashSpaces(value);
  if (!raw || !/^\+?[0-9 ().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    if (!digits.startsWith('63')) return null; // only Philippine numbers
    digits = digits.slice(2);
  } else if (digits.startsWith('63') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  // Mobile: 9XX XXX XXXX
  if (/^9\d{9}$/.test(digits)) return `+63 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  if (!landline) return null;
  // Metro Manila: 2 + 8 digits; provinces: 2-digit area code + 7 or 8 digits.
  if (/^2\d{8}$/.test(digits)) return `+63 2 ${digits.slice(1, 5)} ${digits.slice(5)}`;
  if (/^[3-8]\d{8}$/.test(digits)) return `+63 ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
  if (/^[3-8]\d{9}$/.test(digits)) return `+63 ${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
  return null;
}

module.exports = { squashSpaces, normalizeStudentNumber, normalizePhone };