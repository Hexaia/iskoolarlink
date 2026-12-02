// frontend/js/core/recovery-codes.js
// Shows a fresh set of two-factor recovery codes, with Copy and Download.
// Used by the recovery page after the first sign-in and by Settings.
// The codes exist only in this page's memory; the server keeps hashes.

/** Fills an <ol> with the codes. */
export function renderCodes(list, codes) {
  list.replaceChildren(...codes.map((code) => {
    const item = document.createElement('li');
    item.textContent = code;
    return item;
  }));
}

const asText = (codes) => [
  'IskoolarLink recovery codes',
  `Created: ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}`,
  '',
  'Each code works once. Use one on the sign-in code page if you cannot get the emailed code.',
  'Keep these private. Creating a new set makes these stop working.',
  '',
  ...codes,
  '',
].join('\r\n');

/** Copies the codes; returns true when it worked. */
export async function copyCodes(codes) {
  const text = asText(codes);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for pages that are not https/localhost.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/** Downloads the codes as a .txt file. */
export function downloadCodes(codes) {
  const url = URL.createObjectURL(new Blob([asText(codes)], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'iskoolarlink-recovery-codes.txt';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}