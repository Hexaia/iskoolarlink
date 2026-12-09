// frontend/js/admin/activity.js
// Activity log (revision 9B): every recorded action, newest first, from
// GET /api/admin/activity. Click "Details" on a row to see who did it,
// from which computer, and the before → after of each changed field
// (old value red and struck through, new value green and bold).
// All text is inserted with textContent, never as HTML.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 25;

// What kind of record an entry was about.
const RECORD_WORD = {
  student: 'Student', user: 'Account', invitation: 'Invitation', application: 'Application',
  official_student_records: 'Official student record', admission_records: 'Admission record',
  department: 'Department', section: 'Section', subject: 'Subject', room: 'Room', class: 'Class',
  academic_term: 'Term', settings: 'Settings', setting: 'Settings', legal_document: 'Agreement',
  registration_request: 'Sign-up request', document: 'Document',
};

// Field names kept by older entries -> words.
const FIELD_WORD = {
  firstName: 'first name', middleName: 'middle name', lastName: 'last name', birthDate: 'date of birth',
  gender: 'gender', contactNumber: 'contact number', homeAddress: 'home address',
  emergencyName: 'emergency contact', emergencyRelationship: 'relationship', emergencyNumber: 'emergency number',
  departmentId: 'department', programId: 'program', yearLevel: 'year level',
  universityName: 'university name', campusName: 'campus name', registrarOfficeName: 'registrar’s office',
  registrarEmail: 'registrar email', registrarOfficeHours: 'office hours',
};

const state = { q: '', category: '', who: '', from: '', to: '', page: 1 };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function whenText(iso) {
  const date = new Date(iso);
  const day = date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' });
  const time = date.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
  return { day, time };
}

// ---------------- the details panel of one entry ----------------
function changesTable(changes) {
  const wrap = el('div', 'changes-table-wrap');
  const table = el('table', 'changes-table');
  const head = el('thead');
  const headRow = el('tr');
  headRow.append(el('th', '', 'Field'), el('th', '', 'Before'), el('th', '', 'After'));
  head.append(headRow);
  const body = el('tbody');
  for (const change of changes) {
    const row = el('tr');
    const old = el('td', 'change-before');
    old.append(change.before ? el('del', '', change.before) : el('span', 'change-empty', '(blank)'));
    const now = el('td', 'change-after');
    now.append(change.after ? el('ins', '', change.after) : el('span', 'change-empty', '(blank)'));
    row.append(el('th', '', change.label), old, now);
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function detailsPanel(entry) {
  const panel = el('div', 'activity-details');

  if (entry.changes) {
    panel.append(el('p', 'activity-details-title', 'What changed'), changesTable(entry.changes));
  } else if (entry.notes) {
    panel.append(el('p', 'activity-details-title', 'What changed'));
    const list = el('ul', 'activity-notes');
    entry.notes.forEach((note) => list.append(el('li', '', note)));
    panel.append(list);
  } else if (entry.changedFields) {
    panel.append(el('p', 'activity-muted', `Changed: ${entry.changedFields.map((f) => FIELD_WORD[f] || f).join(', ')}. The old and new values were not recorded for this older entry.`));
  } else {
    panel.append(el('p', 'activity-muted', 'No field changes were recorded for this entry.'));
  }

  if (entry.reason) {
    const reason = el('p', 'activity-meta-line');
    reason.append(el('strong', '', 'Reason: '), document.createTextNode(entry.reason));
    panel.append(reason);
  }

  const meta = el('dl', 'activity-meta');
  const add = (label, value, href) => {
    if (!value) return;
    const item = el('div');
    item.append(el('dt', '', label));
    const dd = el('dd');
    if (href) {
      const link = el('a', '', value);
      link.href = href;
      dd.append(link);
    } else dd.textContent = value;
    item.append(dd);
    meta.append(item);
  };
  if (entry.record) {
    const word = RECORD_WORD[entry.record.type] || entry.record.type;
    const text = entry.record.id ? `${word} #${entry.record.id}` : word;
    add('Record', text, entry.record.type === 'student' && entry.record.id ? `/pages/admin/student.html?id=${entry.record.id}` : null);
  }
  add('Action code', entry.action);
  add('Computer', [entry.ipAddress, entry.browser].filter(Boolean).join(' · '));
  panel.append(meta);
  return panel;
}

// ---------------- the table ----------------
function renderEntries(entries) {
  const body = $('entries');
  body.replaceChildren();
  $('entries-empty').hidden = entries.length > 0;

  for (const entry of entries) {
    const row = el('tr', 'activity-row');
    const { day, time } = whenText(entry.createdAt);
    const when = el('td', 'activity-when');
    const stamp = el('time', '', day);
    stamp.dateTime = entry.createdAt;
    when.append(stamp, el('span', '', time));

    const who = el('td', 'activity-who');
    if (entry.actor) {
      who.append(el('strong', '', entry.actor.name), el('span', '', entry.actor.title));
    } else {
      who.append(el('strong', '', 'System'), el('span', '', 'Automatic'));
    }

    const what = el('td', 'activity-what');
    const tag = el('span', 'activity-tag', entry.categoryLabel);
    tag.dataset.category = entry.category;
    what.append(tag, el('span', 'activity-summary', entry.summary));
    if (entry.changes) what.append(el('span', 'activity-count', `${entry.changes.length} field${entry.changes.length === 1 ? '' : 's'} changed`));

    const open = el('td', 'activity-open');
    const button = el('button', 'btn-link activity-toggle', 'Details');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    const detailsId = `entry-${entry.id}-details`;
    button.setAttribute('aria-controls', detailsId);
    open.append(button);
    row.append(when, who, what, open);

    const detailsRow = el('tr', 'activity-details-row');
    detailsRow.id = detailsId;
    detailsRow.hidden = true;
    const cell = el('td');
    cell.colSpan = 4;
    detailsRow.append(cell);

    button.addEventListener('click', () => {
      const opening = detailsRow.hidden;
      if (opening && !cell.firstChild) cell.append(detailsPanel(entry));
      detailsRow.hidden = !opening;
      button.setAttribute('aria-expanded', String(opening));
      button.textContent = opening ? 'Hide' : 'Details';
      row.classList.toggle('is-open', opening);
    });
    body.append(row, detailsRow);
  }
}

function renderPager({ total, page, pages }) {
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  $('pager-count').textContent = total === 0 ? 'Showing 0 entries' : `Showing ${from}–${to} of ${total} entr${total === 1 ? 'y' : 'ies'}`;
  const nav = $('pager-pages');
  nav.replaceChildren();
  if (pages <= 1) return;
  const add = (label, target, { current = false, disabled = false, aria } = {}) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.disabled = disabled;
    if (aria) b.setAttribute('aria-label', aria);
    if (current) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => { state.page = target; load(); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  for (let p = start; p <= Math.min(pages, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pages, aria: 'Next page' });
}

let loadId = 0; // ignores answers to older searches that arrive late
async function load() {
  const id = ++loadId;
  $('filter-error').textContent = '';
  if (state.from && state.to && state.to < state.from) {
    $('filter-error').textContent = 'The "To" date must be on or after the "From" date.';
    return;
  }
  const params = new URLSearchParams({ page: String(state.page) });
  for (const key of ['q', 'category', 'who', 'from', 'to']) if (state[key]) params.set(key, state[key]);
  try {
    const data = await api.get(`/api/admin/activity?${params}`);
    if (id !== loadId) return;
    state.page = data.page;
    renderEntries(data.entries);
    renderPager(data);
  } catch (error) {
    if (id !== loadId) return;
    await showDialog({ title: 'The activity log could not load.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- filters ----------------
function setupFilters() {
  const form = $('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  let typing = null;
  $('filter-q').addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => { state.q = $('filter-q').value.trim(); state.page = 1; load(); }, 300);
  });
  for (const name of ['category', 'who', 'from', 'to']) {
    form.elements[name].addEventListener('change', () => {
      state[name] = form.elements[name].value;
      state.page = 1;
      load();
    });
  }
  $('filter-clear').addEventListener('click', () => {
    form.reset();
    Object.assign(state, { q: '', category: '', who: '', from: '', to: '', page: 1 });
    load();
  });
}

async function main() {
  await initPortal({ role: 'admin', active: 'activity' });
  setupFilters();
  await load();
}

main();