// frontend/js/core/csv-read.js
// Reads a CSV file in the browser (revision 10D, grade import).
// Handles quotes ("Santos, Carlo"), doubled quotes (""), Windows line
// endings, the invisible mark Excel puts at the start of "CSV UTF-8"
// files, and semicolons (Excel in some regions saves with ; instead of ,).
//
//   import { parseCsv, toCsv } from '/js/core/csv-read.js';
//   const rows = parseCsv(text);   // [['student_number', 'grade'], ['2026-00003', '1.50'], ...]

/** Text -> rows of cells. Empty lines are dropped. */
export function parseCsv(text) {
  const source = String(text).replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const delimiter = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows
    .map((r) => r.map((c) => c.trim()))
    .filter((r) => r.some((c) => c !== ''));
}

/** Rows of cells -> CSV text that Excel opens correctly (with the UTF-8 mark). */
export function toCsv(rows) {
  const escape = (value) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `\uFEFF${rows.map((r) => r.map(escape).join(',')).join('\r\n')}\r\n`;
}