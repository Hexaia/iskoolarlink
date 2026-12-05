// frontend/js/core/fields.js
// "Smart fields" (revision 6): people may type a value any common way;
// the field ignores characters that cannot belong and tidies the value
// when they leave it. The server applies the same rules again
// (backend/utils/normalize.js), so nothing depends on this file alone.
//
// It works on every page that loads it (layout.js and the sign-in /
// sign-up pages import it), for fields added later too, because it
// listens on the whole document. A field gets its kind from
//   - data-field="mobile|phone|student-number|id|email|name|code", or
//   - its name (contactNumber, emergencyNumber, email, firstName, ...).
//
//   mobile          09171234567       -> +63 917 123 4567
//   phone           (046) 123 4567    -> +63 46 123 4567 (mobile also OK)
//   student-number  202600142         -> 2026-00142
//   id              student number, control number or email (sign-in, sign-up)
//   email           " Ana@Mail.com "  -> ana@mail.com
//   name            "Maria   Sheila " -> Maria Sheila (letters unchanged)
//   code            "cosc  101"       -> COSC 101

const BY_NAME = {
  contactNumber: 'mobile',
  emergencyNumber: 'phone',
  email: 'email',
  registrarEmail: 'email',
  firstName: 'name',
  middleName: 'name',
  lastName: 'name',
  emergencyName: 'name',
  studentNumber: 'student-number',
  identifier: 'id',
  idNumber: 'id',
};

const squash = (v) => String(v || '').trim().replace(/\s+/g, ' ');

/** Same rules as backend/utils/normalize.js. Returns null if not a valid number. */
export function normalizePhone(value, { landline = false } = {}) {
  const raw = squash(value);
  if (!raw || !/^\+?[0-9 ().-]+$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    if (!digits.startsWith('63')) return null;
    digits = digits.slice(2);
  } else if (digits.startsWith('63') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (/^9\d{9}$/.test(digits)) return `+63 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  if (!landline) return null;
  if (/^2\d{8}$/.test(digits)) return `+63 2 ${digits.slice(1, 5)} ${digits.slice(5)}`;
  if (/^[3-8]\d{8}$/.test(digits)) return `+63 ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
  if (/^[3-8]\d{9}$/.test(digits)) return `+63 ${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
  return null;
}

export function normalizeStudentNumber(value) {
  const text = squash(value);
  const digits = text.replace(/[\s-]/g, '');
  return /^\d{9}$/.test(digits) ? `${digits.slice(0, 4)}-${digits.slice(4)}` : text.toUpperCase();
}

/** The tidy value for a kind, used when the person leaves the field. */
function tidy(kind, value) {
  switch (kind) {
    case 'mobile': return normalizePhone(value) || squash(value);
    case 'phone': return normalizePhone(value, { landline: true }) || squash(value);
    case 'student-number': return normalizeStudentNumber(value);
    case 'email': return String(value || '').trim().toLowerCase();
    case 'name': return squash(value);
    case 'code': return squash(value).toUpperCase();
    case 'id': {
      const text = String(value || '').trim();
      if (text.includes('@')) return text.toLowerCase();
      return normalizeStudentNumber(text); // student number or control number
    }
    default: return value;
  }
}

// Characters that can never belong in the field are dropped while typing.
const ALLOWED = {
  mobile: /[^0-9+ ()-]/g,
  phone: /[^0-9+ ()-]/g,
  'student-number': /[^0-9 -]/g,
};

const kindOf = (input) => input.dataset.field || BY_NAME[input.name] || null;

document.addEventListener('focusin', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const kind = kindOf(input);
  if ((kind === 'mobile' || kind === 'phone') && !input.getAttribute('inputmode')) input.inputMode = 'tel';
  if (kind === 'student-number' && !input.getAttribute('inputmode')) input.inputMode = 'numeric';
});

document.addEventListener('input', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const pattern = ALLOWED[kindOf(input)];
  if (!pattern || !pattern.test(input.value)) return;
  pattern.lastIndex = 0;
  const at = input.selectionStart;
  const before = input.value.length;
  input.value = input.value.replace(pattern, '');
  const pos = Math.max(0, (at || 0) - (before - input.value.length));
  try { input.setSelectionRange(pos, pos); } catch { /* some input types have no cursor */ }
});

document.addEventListener('focusout', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.readOnly || input.disabled) return;
  const kind = kindOf(input);
  if (!kind || !input.value) return;
  const next = tidy(kind, input.value);
  if (next !== input.value) {
    input.value = next;
    // Let the page react as if the person had typed it (e.g. live previews).
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
});