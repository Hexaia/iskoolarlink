// frontend/js/student/class-picker.js
// "Choose your classes" for irregular students (revision 7B), used by the
// enrollment form (step 3). Shows the classes offered this term with their
// schedules and free seats; the student adds one class per subject.
// The browser warns about clashes and the unit limit right away, and the
// server checks everything again when the choice is saved.
//
//   const picker = setupClassPicker({ programs, onSaved });
//   picker.open(currentChoices, programId);

import { api } from '/js/core/api.js';
import { openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';
import { scheduleText, unitsText } from '/js/core/chosen-classes.js';

const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** The chosen class that meets at the same time as `c`, with the day. */
function clashWith(c, picked) {
  for (const other of picked.values()) {
    if (other.id === c.id || other.subjectId === c.subjectId) continue;
    for (const a of c.meetings) {
      for (const b of other.meetings) {
        if (a.day === b.day && minutes(a.start) < minutes(b.end) && minutes(b.start) < minutes(a.end)) {
          return { other, day: DAY[a.day] };
        }
      }
    }
  }
  return null;
}

export function setupClassPicker({ programs, onSaved }) {
  const dialog = $('class-picker');
  const form = $('picker-filters');
  const picked = new Map(); // class id → class
  let limit = null;
  let results = [];
  let loadId = 0;

  // Filters: program (default: the student's own), year level, search.
  const programSelect = form.elements.programId;
  programSelect.replaceChildren(new Option('All programs', ''), ...programs.map((p) => new Option(p.code, p.id)));

  function total() {
    return [...picked.values()].reduce((sum, c) => sum + c.units, 0);
  }

  function setMessage(text, isError = false) {
    const node = $('picker-message');
    node.textContent = text;
    node.classList.toggle('is-error', isError);
  }

  function renderPicked() {
    const list = $('picker-chosen');
    list.replaceChildren();
    if (!picked.size) list.append(el('li', 'dash-muted', 'No classes yet. Add classes from the list above.'));
    for (const c of picked.values()) {
      const li = el('li', 'picker-chosen-item');
      const text = el('span', '', `${c.code} · ${c.sectionName} · ${c.units} unit${c.units === 1 ? '' : 's'} · ${scheduleText(c.meetings).replace(/\n/g, '; ')}`);
      const remove = el('button', 'picker-remove', 'Remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove ${c.code} ${c.sectionName}`);
      remove.addEventListener('click', () => { picked.delete(c.id); renderAll(); });
      li.append(text, remove);
      list.append(li);
    }
    const units = total();
    const over = limit !== null && units > limit;
    const summary = $('picker-total');
    summary.textContent = `${picked.size} class${picked.size === 1 ? '' : 'es'} · ${unitsText(units, limit)}${over ? ' (over the limit)' : ''}`;
    summary.classList.toggle('is-error', over);
    $('picker-save').disabled = picked.size === 0;
  }

  function renderResults() {
    const body = $('picker-results');
    body.replaceChildren();
    $('picker-empty').hidden = results.length > 0;
    for (const c of results) {
      const tr = el('tr');
      const subject = el('td');
      subject.append(el('strong', '', c.code), el('span', 'chosen-title', c.title));
      const seats = el('td', c.seatsLeft > 0 ? '' : 'picker-full', c.seatsLeft > 0 ? `${c.seatsLeft} left` : 'Full');

      const action = el('td', 'picker-action');
      const isPicked = picked.has(c.id);
      const sameSubject = [...picked.values()].find((p) => p.subjectId === c.subjectId && p.id !== c.id);
      const clash = isPicked ? null : clashWith(c, picked);
      const button = el('button', isPicked ? 'btn btn-secondary' : 'btn btn-primary',
        isPicked ? 'Remove' : sameSubject ? 'Switch here' : 'Add');
      button.type = 'button';
      button.setAttribute('aria-label', `${button.textContent}: ${c.code} ${c.sectionName}`);
      if (!isPicked && c.seatsLeft <= 0) button.disabled = true;
      if (!isPicked && clash) {
        button.disabled = true;
        action.append(el('span', 'picker-note', `Clashes with ${clash.other.code} on ${clash.day}`));
      } else if (sameSubject && !isPicked) {
        action.append(el('span', 'picker-note', `Replaces ${sameSubject.sectionName}`));
      }
      button.addEventListener('click', () => {
        if (isPicked) picked.delete(c.id);
        else {
          if (sameSubject) picked.delete(sameSubject.id);
          picked.set(c.id, c);
        }
        renderAll();
      });
      action.prepend(button);

      tr.append(
        subject,
        el('td', '', c.units),
        el('td', '', c.sectionName),
        el('td', 'chosen-schedule', scheduleText(c.meetings)),
        el('td', '', c.instructor || '—'),
        seats,
        action,
      );
      if (isPicked) tr.classList.add('is-picked');
      body.append(tr);
    }
  }

  function renderAll() {
    renderResults();
    renderPicked();
  }

  async function search() {
    const id = ++loadId;
    const params = new URLSearchParams();
    const f = form.elements;
    if (f.programId.value) params.set('programId', f.programId.value);
    if (f.yearLevel.value) params.set('yearLevel', f.yearLevel.value);
    if (f.q.value.trim()) params.set('q', f.q.value.trim());
    $('picker-loading').hidden = false;
    try {
      const data = await api.get(`/api/student/application/classes/offerings?${params}`);
      if (id !== loadId) return;
      results = data.classes;
      setMessage(data.more ? 'Only the first 300 classes are listed. Narrow the search to see the rest.' : '');
      renderAll();
    } catch (error) {
      if (id === loadId) setMessage(error.message, true);
    } finally {
      if (id === loadId) $('picker-loading').hidden = true;
    }
  }

  let timer;
  form.addEventListener('input', (event) => {
    if (event.target.name !== 'q') return;
    clearTimeout(timer);
    timer = setTimeout(search, 300);
  });
  form.addEventListener('change', (event) => { if (event.target.name !== 'q') search(); });
  form.addEventListener('submit', (event) => { event.preventDefault(); search(); });

  $('picker-save').addEventListener('click', async () => {
    const button = $('picker-save');
    setBusy(button, true, 'Saving...');
    try {
      const result = await api.put('/api/student/application/classes', { classIds: [...picked.keys()] });
      dialog.close();
      await onSaved(result);
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      setBusy(button, false);
      $('picker-save').disabled = picked.size === 0;
    }
  });

  return {
    /** choices: { classes, limit } from the server; programId: the default filter. */
    open(choices, programId) {
      picked.clear();
      for (const c of (choices && choices.classes) || []) picked.set(c.id, c);
      limit = choices ? choices.limit : null;
      form.elements.programId.value = programId ? String(programId) : '';
      form.elements.yearLevel.value = '';
      form.elements.q.value = '';
      setMessage('');
      results = [];
      renderAll();
      openStaticDialog(dialog);
      search();
    },
  };
}