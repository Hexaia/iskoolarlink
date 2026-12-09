// frontend/js/admin/students.js
// Student directory (A02): four cards, filters, the student table and the
// archive view. "View →" opens the Student profile page (A11).

import { initPortal } from '/js/core/layout.js';
import { renderStudentTabs } from '/js/admin/students-tabs.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

// Status for the chosen term -> [label, badge class]
const STATUS = {
  enrolled: ['Enrolled', 'badge-enrolled'],
  approved: ['Approved', 'badge-approved'],
  under_review: ['Under Review', 'badge-review'],
  pending: ['Pending', 'badge-pending'],
  for_compliance: ['For Compliance', 'badge-compliance'],
  rejected: ['Rejected', 'badge-rejected'],
  not_submitted: ['Draft', 'badge-neutral'],
  not_applied: ['Not applied', 'badge-neutral'],
  dropped: ['Dropped', 'badge-neutral'],
  withdrawn: ['Withdrawn', 'badge-neutral'],
};
const YEAR = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year', 5: '5th year', 6: '6th year' };

const filters = { search: '', departmentId: '', programId: '', status: '', termId: '', archived: '', page: 1 };
let programs = [];

const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const formatDate = (iso) => (iso
  ? new Date(iso).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' })
  : '—');
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** "Isabella M. Reyes": first name, middle initial, last name (like the design). */
function fullName(s) {
  const middle = s.middleName ? ` ${s.middleName.charAt(0)}.` : '';
  return `${s.firstName}${middle} ${s.lastName}`;
}

// ---------------- page mode: directory or archive ----------------
function syncMode() {
  const archive = filters.archived === '1';
  document.getElementById('list-title').textContent = archive ? 'Archived records' : 'All students';
  document.getElementById('list-reset').textContent = archive ? '← Back to directory' : 'View all →';
  document.getElementById('status-head').textContent = archive ? 'Archived on' : 'Status';
  document.getElementById('filter-status').hidden = archive;
  // Keep the mode in the address, so "Back" from a profile returns here.
  const url = new URL(window.location.href);
  if (archive) url.searchParams.set('view', 'archive');
  else url.searchParams.delete('view');
  window.history.replaceState(null, '', url);
}

// ---------------- rendering ----------------
function render(data) {
  const { stats } = data;
  document.getElementById('stat-total').textContent = formatNumber(stats.total);
  document.getElementById('stat-enrolled').textContent = formatNumber(stats.enrolled);
  document.getElementById('stat-enrolled-pct').textContent = percent(stats.enrolled, stats.total);
  document.getElementById('stat-not').textContent = formatNumber(stats.notEnrolled);
  document.getElementById('stat-not-pct').textContent = percent(stats.notEnrolled, stats.total);
  document.getElementById('stat-archived').textContent = formatNumber(stats.archived);

  const archive = filters.archived === '1';
  const body = document.getElementById('students');
  body.replaceChildren();
  document.getElementById('students-empty').hidden = data.students.length > 0;

  for (const s of data.students) {
    const last = el('td');
    const archivedRow = !archive && Number(s.isArchived) === 1;
    if (archive) {
      last.textContent = formatDate(s.archivedAt);
      last.className = 'col-muted col-nowrap';
    } else if (archivedRow) {
      // Archived students sit at the bottom of the directory, in gray (revision 8).
      last.append(el('span', 'badge badge-neutral', 'Archived'));
    } else {
      const [label, cls] = STATUS[s.status] || [s.status, 'badge-neutral'];
      last.append(el('span', `badge ${cls}`, label));
    }

    const link = el('a', 'manage-link', 'View →');
    link.href = `/pages/admin/student.html?id=${s.id}`;
    link.setAttribute('aria-label', `View ${fullName(s)}`);
    const action = el('td');
    action.append(link);

    const tr = el('tr');
        if (archivedRow) tr.classList.add('row-muted');
    tr.append(
      el('td', 'col-name col-nowrap', s.studentNumber || '—'),
      el('td', 'col-muted', fullName(s)),
      el('td', 'col-muted', s.departmentCode || '—'),
      el('td', 'col-muted col-program', s.programName || '—'),
      el('td', 'col-muted col-nowrap', YEAR[s.yearLevel] || '—'),
      last,
      action
    );
    body.append(tr);
  }
  renderPager(data);
}

function renderPager({ total, page, pageCount, pageSize }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  document.getElementById('pager-count').textContent =
    total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${formatNumber(total)} record${total === 1 ? '' : 's'}`;
  const nav = document.getElementById('pager-pages');
  nav.replaceChildren();
  if (pageCount <= 1) return;
  const add = (label, target, opts = {}) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.disabled = Boolean(opts.disabled);
    if (opts.current) b.setAttribute('aria-current', 'page');
    if (opts.aria) b.setAttribute('aria-label', opts.aria);
    b.addEventListener('click', () => { filters.page = target; load(); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pageCount, aria: 'Next page' });
}

async function load() {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'status' && filters.archived === '1') continue; // status means nothing in the archive
    if (value) params.set(key, value);
  }
  try {
    const data = await api.get(`/api/admin/students?${params}`);
    filters.page = data.page; // the server may correct a page that no longer exists
    render(data);
  } catch (error) {
    await showDialog({ title: 'The directory could not load.', message: error.message, confirmText: 'Close' });
  }
}

// ---------------- filters ----------------
/** Program choices follow the chosen department. */
function fillPrograms() {
  const select = document.getElementById('filter-program');
  select.replaceChildren(new Option('Program: All', ''));
  programs
    .filter((p) => !filters.departmentId || String(p.departmentId) === filters.departmentId)
    .forEach((p) => select.append(new Option(p.name, p.id)));
  select.value = filters.programId;
}

/** Clears search, department, program and status (keeps the term and mode). */
function clearFilters() {
  const form = document.getElementById('filters');
  Object.assign(filters, { search: '', departmentId: '', programId: '', status: '', page: 1 });
  form.elements.search.value = '';
  form.elements.departmentId.value = '';
  form.elements.status.value = '';
  fillPrograms();
}

async function main() {
    await initPortal({ role: 'admin', active: 'students' });
      renderStudentTabs('list');
  try {
    const options = await api.get('/api/admin/students/options');
    programs = options.programs;
    const dept = document.getElementById('filter-department');
    options.departments.forEach((d) => dept.append(new Option(d.code, d.id)));
    fillPrograms();
    const term = document.getElementById('filter-term');
    // "AY 2026–2027 · First semester" -> "2026–2027 · 1st sem" so it fits.
    const short = (label) => label.replace('AY ', '').replace('First semester', '1st sem')
      .replace('Second semester', '2nd sem');
    options.terms.forEach((t) => term.append(new Option(short(t.label), t.id)));
    const current = options.terms.find((t) => t.isCurrent);
    if (current) {
      term.value = current.id;
      filters.termId = String(current.id);
    }
  } catch (error) {
    await showDialog({ title: 'Filters could not load.', message: error.message, confirmText: 'Close' });
  }

  if (new URLSearchParams(window.location.search).get('view') === 'archive') filters.archived = '1';
  syncMode();

  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  let timer;
  form.addEventListener('input', (event) => {
    if (event.target.name !== 'search') return;
    clearTimeout(timer);
    timer = setTimeout(() => { filters.search = event.target.value.trim(); filters.page = 1; load(); }, 300);
  });
  form.addEventListener('change', (event) => {
    const { name, value } = event.target;
    if (name === 'search') return;
    filters[name] = value;
    if (name === 'departmentId') {
      filters.programId = '';
      fillPrograms();
    }
    filters.page = 1;
    load();
  });

  document.getElementById('view-archive').addEventListener('click', () => {
    filters.archived = '1';
    clearFilters();
    syncMode();
    load();
  });
  document.getElementById('list-reset').addEventListener('click', () => {
    filters.archived = '';
    clearFilters();
    syncMode();
    load();
  });
  document.getElementById('clear-filters').addEventListener('click', () => {
    clearFilters();
    load();
  });

  await load();
}

main();