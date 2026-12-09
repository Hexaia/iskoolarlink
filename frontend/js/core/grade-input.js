// frontend/js/core/grade-input.js
// Reads what the registrar typed in a grade box (revision 10).
// The final grade is typed directly; no percentage is converted.
//
// Shortcuts (first digit = the whole number, second digit = quarter steps):
//   1 -> 1.00   11 -> 1.25   12 -> 1.50   13 -> 1.75
//   2 -> 2.00   21 -> 2.25   22 -> 2.50   23 -> 2.75
//   3 -> 3.00   4 -> 4.00    5 -> 5.00
//   i -> INC    d -> DRP
// The full grade also works: 1.25, 1.5, inc, drp.
// Only grades in the school's grade table (validGrades) are accepted.
//
//   import { readGrade, gradeText, shortcutFor } from '/js/core/grade-input.js';
//   readGrade('12', [1, 1.25, 1.5, ...])  ->  { kind: 'grade', grade: 1.5 }

/** 1.5 -> "1.50" (every grade is shown with two decimals). */
export const gradeText = (n) => (n === null || n === undefined || n === '' ? '' : Number(n).toFixed(2));

const SPECIAL_WORDS = { i: 'INC', inc: 'INC', d: 'DRP', drp: 'DRP' };

/**
 * @param {string} raw - what was typed
 * @param {number[]} validGrades - e.g. [1, 1.25, ... 5]
 * @param {string[]} [specials] - allowed special codes, e.g. ['INC', 'DRP']
 * @returns {{kind:'empty'}|{kind:'grade',grade:number}|{kind:'special',code:string}|{kind:'invalid'}}
 */
export function readGrade(raw, validGrades, specials = ['INC', 'DRP']) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === '') return { kind: 'empty' };

  const code = SPECIAL_WORDS[text];
  if (code) return specials.includes(code) ? { kind: 'special', code } : { kind: 'invalid' };

  let grade = NaN;
  if (/^\d$/.test(text)) {
    grade = Number(text); // 2 -> 2.00
  } else if (/^\d[1-3]$/.test(text)) {
    grade = Number(text[0]) + Number(text[1]) * 0.25; // 12 -> 1.50
  } else if (/^\d\.\d{1,2}$/.test(text)) {
    grade = Number(text); // 1.25 or 1.5
  }
  return validGrades.includes(grade) ? { kind: 'grade', grade } : { kind: 'invalid' };
}

/**
 * For CSV import (10D): FULL grades only, no shortcuts. Accepts 1.25, 1.5,
 * 1.50, 2 (Excel often drops the trailing zeros) and INC / DRP.
 * Shortcuts such as 12 or i are refused here. Same result shape as readGrade.
 */
export function readFullGrade(raw, validGrades, specials = ['INC', 'DRP']) {
  const text = String(raw ?? '').trim();
  if (text === '') return { kind: 'empty' };
  const code = text.toUpperCase();
  if (code === 'INC' || code === 'DRP') return specials.includes(code) ? { kind: 'special', code } : { kind: 'invalid' };
  const grade = /^\d(\.\d{1,2})?$/.test(text) ? Number(text) : NaN;
  return validGrades.includes(grade) ? { kind: 'grade', grade } : { kind: 'invalid' };
}

/** The shortest thing to type for a grade: 1.5 -> "12", 3 -> "3". */
export function shortcutFor(grade) {
  const whole = Math.floor(grade);
  const quarters = Math.round((grade - whole) / 0.25);
  return quarters ? `${whole}${quarters}` : String(whole);
}

/** "Passed" / "Incomplete" / "Failed" / "Dropped", the same as the server. */
export function remarkFor(grade, special) {
  if (special === 'INC') return 'Incomplete';
  if (special === 'DRP') return 'Dropped';
  if (grade === null || grade === undefined) return '';
  if (grade <= 3) return 'Passed';
  if (grade === 4) return 'Incomplete';
  return 'Failed';
}