// frontend/js/core/grid.js
// A small spreadsheet-like table for typing many rows at once (revision 6D).
// Plain inputs and dropdowns in a table, so it works with the keyboard,
// screen readers and copy/paste from Excel or Google Sheets.
//
//   import { createGrid, setupGridDialog } from '/js/core/grid.js';
//   const grid = createGrid({
//     label: 'Student records',
//     columns: [
//       { key: 'number', heading: 'student_number', label: 'Student number', width: 150, field: 'student-number' },
//       { key: 'status', heading: 'status', label: 'Status', options: [['', '—'], ['active', 'Active']] },
//     ],
//   });
//
// The grid never decides what is valid: "Check" turns the rows into a CSV
// and sends it to the same preview endpoint as the CSV import, then marks
// the cells the server says have problems. "Save" sends the same CSV to
// the import endpoint. So there is only one set of rules (on the server).

import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';

const MAX_ROWS = 1000;
const START_ROWS = 20;
const RESULT_LABEL = { new: 'New', update: 'Will update', unchanged: 'No change', error: 'Problem' };

// "Last name", "last_name", "LASTNAME" → "lastname" (for matching headings and choices)
const simple = (v) => String(v === null || v === undefined ? '' : v).toLowerCase().replace(/[^a-z0-9]/g, '');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/** One CSV cell: quoted when it holds a comma, quote or line break. */
function csvCell(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Text copied from Excel / Google Sheets (tab-separated) → rows of cells. */
function parseClipboard(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === '\t') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/**
 * Builds the grid. Columns:
 *   key      the field name the server uses for errors (e.g. 'lastName')
 *   heading  the CSV heading sent to the server (e.g. 'last_name')
 *   label    shown in the header
 *   width    in pixels (optional)
 *   options  [[value, label], ...] → a dropdown cell
 *   match    (text) => value, for pasted text in a dropdown cell (optional)
 *   aliases  other headings recognised when a heading row is pasted
 *   field    data-field for the smart-field tidying (optional)
 *   placeholder
 */
export function createGrid({ columns, label, rows = START_ROWS }) {
  const table = el('table', 'grid-table');
  table.setAttribute('aria-label', label);
  const colgroup = el('colgroup');
  // # | Check result | the columns | ×   (the result first, so it is always in view)
  colgroup.append(el('col', 'grid-col-index'), el('col', 'grid-col-result'));
  columns.forEach((c) => {
    const col = el('col');
    if (c.width) col.style.width = `${c.width}px`;
    colgroup.append(col);
  });
  colgroup.append(el('col', 'grid-col-remove'));

  const head = el('thead');
  const headRow = el('tr');
  const corner = el('th', 'grid-index', '#');
  corner.scope = 'col';
  const resultHead = el('th', '', 'Check');
  resultHead.scope = 'col';
  headRow.append(corner, resultHead);
  columns.forEach((c) => {
    const th = el('th', '', c.label);
    th.scope = 'col';
    headRow.append(th);
  });
  const removeHead = el('th');
  removeHead.scope = 'col';
  removeHead.append(el('span', 'visually-hidden', 'Clear row'));
  headRow.append(removeHead);
  head.append(headRow);

  const body = el('tbody');
  table.append(colgroup, head, body);

  const grid = { element: table, columns, onChange: null };

  // ---------------- cells ----------------
  function fillOptions(select, options, keep) {
    select.replaceChildren(...options.map(([value, text]) => {
      const o = el('option', '', text);
      o.value = value;
      return o;
    }));
    if (keep !== undefined) setValue(select, keep);
  }

  /** Sets a cell's value. A pasted value that isn't a choice is kept (the check reports it). */
  function setValue(control, value, column) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    if (control.tagName !== 'SELECT') {
      control.value = text;
      return;
    }
    const col = column || columns[Number(control.dataset.col)];
    let chosen = col && col.match ? col.match(text) : undefined;
    if (chosen === undefined) {
      const found = [...control.options].find((o) => simple(o.value) === simple(text) || simple(o.textContent) === simple(text));
      chosen = found ? found.value : undefined;
    }
    if (chosen === undefined) {
      // Keep what was pasted so nothing is lost; the check will mark it.
      const extra = el('option', '', text);
      extra.value = text;
      extra.dataset.unknown = 'true';
      control.append(extra);
      chosen = text;
    }
    control.value = chosen;
  }

  function makeRow() {
    const tr = el('tr');
    const index = el('th', 'grid-index');
    index.scope = 'row';
    const result = el('td', 'grid-result');
    tr.append(index, result);
    columns.forEach((c, i) => {
      const td = el('td', 'grid-cell');
      let control;
      if (c.options) {
        control = el('select', 'grid-input');
        fillOptions(control, c.options);
      } else {
        control = el('input', 'grid-input');
        control.type = 'text';
        control.autocomplete = 'off';
        control.spellcheck = false;
        if (c.field) control.dataset.field = c.field;
        if (c.maxLength) control.maxLength = c.maxLength;
      }
      control.dataset.col = String(i);
      control.setAttribute('aria-label', c.label);
      td.append(control);
      tr.append(td);
    });
    const removeCell = el('td', 'grid-remove');
    const remove = el('button', 'grid-remove-btn', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Clear this row');
    remove.addEventListener('click', () => {
      clearRow(tr);
      changed(tr);
    });
    removeCell.append(remove);
    tr.append(removeCell);
    return tr;
  }

  const rowsOf = () => [...body.rows];
  const controlsOf = (tr) => [...tr.querySelectorAll('.grid-input')];

  function renumber() {
    rowsOf().forEach((tr, i) => {
      tr.cells[0].textContent = String(i + 1);
      controlsOf(tr).forEach((c, j) => {
        c.setAttribute('aria-label', `${columns[j].label}, row ${i + 1}`);
        // Examples only in the first row, so the table stays readable.
        if (c.tagName === 'INPUT') c.placeholder = i === 0 && columns[j].placeholder ? columns[j].placeholder : '';
      });
    });
  }

  function clearMarks(tr) {
    tr.classList.remove('is-error', 'is-ok');
    const result = tr.querySelector('.grid-result');
    result.textContent = '';
    tr.querySelectorAll('.grid-cell').forEach((td) => {
      td.classList.remove('is-invalid');
      td.querySelector('.grid-input').removeAttribute('aria-invalid');
    });
  }

  function clearRow(tr) {
    controlsOf(tr).forEach((c) => {
      c.querySelectorAll('option[data-unknown]').forEach((o) => o.remove());
      c.value = c.tagName === 'SELECT' ? (c.options[0] ? c.options[0].value : '') : '';
    });
    clearMarks(tr);
  }

  function changed(tr) {
    if (tr) clearMarks(tr);
    if (grid.onChange) grid.onChange();
  }

  grid.addRows = (count) => {
    const room = MAX_ROWS - body.rows.length;
    const n = Math.max(0, Math.min(count, room));
    for (let i = 0; i < n; i += 1) body.append(makeRow());
    renumber();
    return n;
  };

  grid.rowCount = () => body.rows.length;

  // ---------------- moving around ----------------
  function focusCell(row, col) {
    const tr = body.rows[row];
    if (!tr) return;
    const control = controlsOf(tr)[Math.max(0, Math.min(col, columns.length - 1))];
    control.focus();
    if (control.select && control.tagName === 'INPUT') control.select();
  }

  table.addEventListener('keydown', (event) => {
    const control = event.target.closest('.grid-input');
    if (!control) return;
    const row = control.closest('tr').sectionRowIndex;
    const col = Number(control.dataset.col);
    const isInput = control.tagName === 'INPUT';
    const atStart = isInput && control.selectionStart === 0 && control.selectionEnd === 0;
    const atEnd = isInput && control.selectionStart === control.value.length && control.selectionEnd === control.value.length;

    if (event.key === 'Enter') {
      event.preventDefault();
      const next = event.shiftKey ? row - 1 : row + 1;
      if (next >= body.rows.length) grid.addRows(1);
      focusCell(next, col);
    } else if (event.key === 'ArrowDown' && isInput) {
      event.preventDefault();
      focusCell(row + 1, col);
    } else if (event.key === 'ArrowUp' && isInput) {
      event.preventDefault();
      focusCell(row - 1, col);
    } else if (event.key === 'ArrowLeft' && (!isInput || atStart) && col > 0) {
      event.preventDefault();
      focusCell(row, col - 1);
    } else if (event.key === 'ArrowRight' && (!isInput || atEnd) && col < columns.length - 1) {
      event.preventDefault();
      focusCell(row, col + 1);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && !isInput) {
      event.preventDefault();
      control.value = control.options[0] ? control.options[0].value : '';
      changed(control.closest('tr'));
    }
  });

  table.addEventListener('input', (event) => {
    if (event.target.closest('.grid-input')) changed(event.target.closest('tr'));
  });
  table.addEventListener('change', (event) => {
    if (event.target.closest('.grid-input')) changed(event.target.closest('tr'));
  });

  // ---------------- paste from Excel / Google Sheets ----------------
  /** Is this pasted row the heading row? Then it says which column is which. */
  function headingMap(cells) {
    const map = [];
    let known = 0;
    let filled = 0;
    cells.forEach((cell, i) => {
      if (!simple(cell)) return;
      filled += 1;
      const index = columns.findIndex((c) => [c.heading, c.label, c.key, ...(c.aliases || [])].some((name) => simple(name) === simple(cell)));
      if (index >= 0) { map[i] = index; known += 1; }
    });
    return filled > 0 && known >= Math.max(2, Math.ceil(filled / 2)) ? map : null;
  }

  table.addEventListener('paste', (event) => {
    const control = event.target.closest('.grid-input');
    if (!control) return;
    const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return; // one value: normal paste
    event.preventDefault();

    let data = parseClipboard(text).filter((cells) => cells.some((c) => c.trim() !== ''));
    if (!data.length) return;
    const startRow = control.closest('tr').sectionRowIndex;
    let startCol = Number(control.dataset.col);
    let map = null;
    const headings = headingMap(data[0]);
    if (headings) {
      map = headings;
      data = data.slice(1);
      startCol = 0;
    }
    const needed = startRow + data.length - body.rows.length;
    if (needed > 0) grid.addRows(needed);
    const fit = Math.min(data.length, body.rows.length - startRow);

    for (let r = 0; r < fit; r += 1) {
      const tr = body.rows[startRow + r];
      const controls = controlsOf(tr);
      data[r].forEach((value, i) => {
        const target = map ? map[i] : startCol + i;
        if (target === undefined || target >= columns.length) return;
        setValue(controls[target], value);
      });
      clearMarks(tr);
    }
    if (grid.onChange) grid.onChange();
    if (fit < data.length) {
      showDialog({
        title: 'Some rows were not pasted.',
        message: `The table holds at most ${MAX_ROWS} rows. ${data.length - fit} pasted row${data.length - fit === 1 ? '' : 's'} did not fit; use Import CSV for very long lists.`,
        confirmText: 'Close',
      });
    }
  });

  // ---------------- reading and marking ----------------
  const isBlank = (tr) => controlsOf(tr).every((c) => c.value.trim() === '');

  /** The filled rows as CSV, plus which table row each CSV line came from. */
  grid.toCsv = () => {
    const lines = [columns.map((c) => csvCell(c.heading)).join(',')];
    const rowsByLine = new Map();
    rowsOf().forEach((tr) => {
      if (isBlank(tr)) return;
      lines.push(controlsOf(tr).map((c) => csvCell(c.value.trim())).join(','));
      rowsByLine.set(lines.length, tr); // CSV line number, as the server counts it
    });
    return { csv: `${lines.join('\r\n')}\r\n`, count: rowsByLine.size, rowsByLine };
  };

  /** Shows the server's preview: a result per row, red outline on bad cells. */
  grid.showResults = (results, rowsByLine) => {
    rowsOf().forEach(clearMarks);
    let firstBad = null;
    for (const r of results) {
      const tr = rowsByLine.get(r.line);
      if (!tr) continue;
      const result = tr.querySelector('.grid-result');
      if (r.status === 'error') {
        tr.classList.add('is-error');
        result.textContent = r.message || 'Problem';
        const fields = r.fields && r.fields.length ? r.fields : [];
        controlsOf(tr).forEach((control, i) => {
          if (fields.includes(columns[i].key)) {
            control.closest('td').classList.add('is-invalid');
            control.setAttribute('aria-invalid', 'true');
            if (!firstBad) firstBad = control;
          }
        });
        if (!firstBad) firstBad = controlsOf(tr)[0];
      } else {
        tr.classList.add('is-ok');
        result.textContent = r.message ? `${RESULT_LABEL[r.status]} · ${r.message}` : RESULT_LABEL[r.status];
      }
    }
    return firstBad;
  };

  /** After saving: empties the saved rows and moves the problem rows to the top. */
  grid.keepOnly = (keep) => {
    const kept = rowsOf().filter((tr) => keep.has(tr));
    rowsOf().forEach((tr) => { if (!keep.has(tr)) tr.remove(); });
    body.append(...kept);
    if (body.rows.length < START_ROWS) grid.addRows(START_ROWS - body.rows.length);
    renumber();
  };

  grid.clear = () => {
    body.replaceChildren();
    grid.addRows(START_ROWS);
    if (grid.onChange) grid.onChange();
  };

  grid.isEmpty = () => rowsOf().every(isBlank);

  /** Replaces a dropdown column's choices (e.g. programs loaded later). */
  grid.setOptions = (key, options) => {
    const index = columns.findIndex((c) => c.key === key);
    if (index < 0) return;
    columns[index].options = options;
    rowsOf().forEach((tr) => {
      const select = controlsOf(tr)[index];
      fillOptions(select, options, select.value);
    });
  };

  grid.focusFirst = () => focusCell(0, 0);

  grid.addRows(rows);
  return grid;
}

/**
 * Wires a <dialog> that holds a grid: Check, Save, + Add rows, Clear.
 * The dialog needs these inside it:
 *   [data-grid-holder]  where the table goes
 *   [data-grid-title]   [data-grid-hint]   [data-grid-totals]   [data-grid-message]
 *   [data-grid-add]     [data-grid-clear]  [data-grid-check]    [data-grid-save]
 *   const editor = setupGridDialog(document.getElementById('grid-dialog'));
 *   editor.open({ grid, title, hint, previewUrl, importUrl, fileName, noun, onSaved });
 */
export function setupGridDialog(dialog) {
  const $ = (name) => dialog.querySelector(`[data-grid-${name}]`);
  let current = null; // the setup passed to open()
  let checked = null; // { csv, rowsByLine } of the last check, while nothing changed since

  function setMessage(text, isError = false) {
    const node = $('message');
    node.textContent = text;
    node.classList.toggle('is-error', isError);
  }

  function setTotals(totals) {
    const list = $('totals');
    if (!totals) { list.replaceChildren(); return; }
    list.replaceChildren(...['new', 'update', 'unchanged', 'error'].map((k) => {
      const li = el('li', '', `${RESULT_LABEL[k]}: ${totals[k]}`);
      li.dataset.kind = k;
      return li;
    }));
  }

  function refreshSave() {
    const save = $('save');
    const count = checked ? checked.totals.new + checked.totals.update : 0;
    save.disabled = !checked || count === 0;
    save.textContent = checked && count ? `Save ${count} ${current.noun}${count === 1 ? '' : 's'}` : 'Save';
  }

  function onChange() {
    if (checked) {
      checked = null;
      setTotals(null);
      setMessage('Something changed. Press Check again before saving.');
    }
    refreshSave();
  }

  $('add').addEventListener('click', () => {
    const added = current.grid.addRows(10);
    if (!added) setMessage('The table is full (1,000 rows). Save these first, or use Import CSV for very long lists.', true);
  });

  $('clear').addEventListener('click', async () => {
    if (current.grid.isEmpty()) return;
    const ok = await showDialog({
      title: 'Clear the whole table?',
      message: 'Everything typed in the table will be removed. Nothing saved is affected.',
      confirmText: 'Clear table',
      cancelText: 'Keep typing',
      danger: true,
    });
    if (!ok) return;
    current.grid.clear();
    checked = null;
    setTotals(null);
    setMessage('');
    refreshSave();
    current.grid.focusFirst();
  });

  $('check').addEventListener('click', async () => {
    const { csv, count, rowsByLine } = current.grid.toCsv();
    if (!count) {
      setMessage('The table is empty. Type or paste at least one row.', true);
      current.grid.focusFirst();
      return;
    }
    const button = $('check');
    setBusy(button, true, 'Checking...');
    try {
      const file = new File([csv], current.fileName, { type: 'text/csv' });
      const result = await api.upload(current.previewUrl, file);
      checked = { csv, rowsByLine, totals: result.totals };
      setTotals(result.totals);
      const firstBad = current.grid.showResults(result.rows, rowsByLine);
      const count2 = result.totals.new + result.totals.update;
      if (result.totals.error) {
        setMessage(`${result.totals.error} row${result.totals.error === 1 ? ' has' : 's have'} problems (in red). Fix them and press Check again, or save the others now: rows with problems are skipped.`, true);
        if (firstBad) firstBad.focus();
      } else if (count2) {
        setMessage('Everything looks right. Nothing is saved until you press Save.');
      } else {
        setMessage(`Every ${current.noun} here is already saved with these details.`);
      }
    } catch (error) {
      checked = null;
      setTotals(null);
      setMessage(error.message, true);
    } finally {
      setBusy(button, false);
      refreshSave();
    }
  });

  $('save').addEventListener('click', async () => {
    if (!checked) return;
    const button = $('save');
    setBusy(button, true, 'Saving...');
    const { csv } = checked;
    try {
      const file = new File([csv], current.fileName, { type: 'text/csv' });
      const { totals } = await api.upload(current.importUrl, file);
      // Keep only the rows with problems, so they can be fixed.
      const keep = new Set([...current.grid.element.tBodies[0].rows].filter((tr) => tr.classList.contains('is-error')));
      current.grid.keepOnly(keep);
      checked = null;
      setTotals(null);
      const summary = `${totals.new} new, ${totals.update} updated, ${totals.unchanged} unchanged${totals.error ? `, ${totals.error} skipped because of problems` : ''}.`;
      if (keep.size) {
        setMessage(`Saved: ${summary} The rows with problems are still here to fix.`);
      } else {
        dialog.close();
        await showDialog({ title: `${current.noun[0].toUpperCase()}${current.noun.slice(1)}s saved.`, message: summary, confirmText: 'Done' });
      }
      if (current.onSaved) await current.onSaved(totals);
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      setBusy(button, false);
      refreshSave();
    }
  });

  return {
    open(setup) {
      if (current && current.grid !== setup.grid) checked = null;
      current = setup;
      setup.grid.onChange = onChange;
      $('title').textContent = setup.title;
      $('hint').textContent = setup.hint;
      $('holder').replaceChildren(setup.grid.element);
      if (!checked) { setTotals(null); setMessage(''); }
      refreshSave();
      openStaticDialog(dialog);
      setup.grid.focusFirst();
    },
  };
}

// ---------------- shared column helpers ----------------
/** Year level choices for a dropdown column ('' = not given). */
export const YEAR_CHOICES = [['', '—'], ['1', '1st'], ['2', '2nd'], ['3', '3rd'], ['4', '4th'], ['5', '5th'], ['6', '6th']];

/** Pasted "3", "3rd", "3rd year", "Third" → "3" (undefined if unreadable). */
export function matchYearLevel(text) {
  const t = simple(text).replace(/(year|yr)$/, '');
  if (!t) return '';
  const words = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5', sixth: '6' };
  if (words[t]) return words[t];
  const m = t.match(/^([1-6])(st|nd|rd|th)?$/);
  return m ? m[1] : undefined;
}