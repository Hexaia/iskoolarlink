// frontend/js/admin/applications.js
// Enrollment Management (A03): four cards, status tabs, filters and the
// application queue. "Review →" opens the Review application page (A12).

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const STATUS = {
  pending: ['Pending', 'badge-pending'],
  under_review: ['Under Review', 'badge-review'],
  for_compliance: ['For Compliance', 'badge-compliance'],
  approved: ['Approved', 'badge-approved'],
  rejected: ['Rejected', 'badge-rejected'],
};

const filters = { status: '', search: '', departmentId: '', termId: '', page: 1 };
const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const formatDate = (iso) => (iso
  ? new Date(iso).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' })
  : '—');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function render(data) {
  const { stats, tabs } = data;
  document.getElementById('stat-all').textContent = formatNumber(stats.applications || 0);
  document.getElementById('stat-review').textContent = formatNumber(stats.awaitingReview || 0);
  document.getElementById('stat-compliance').textContent = formatNumber(stats.forCompliance || 0);
  document.getElementById('stat-approved').textContent = formatNumber(stats.approved || 0);
  document.getElementById('stat-percent').textContent = stats.applications ? `${stats.approvedPercent}%` : '';
  document.querySelectorAll('[data-count]').forEach((n) => { n.textContent = formatNumber(tabs[n.dataset.count] || 0); });
  document.querySelectorAll('#status-tabs button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.status === filters.status));
  });

  const body = document.getElementById('applications');
  body.replaceChildren();
  document.getElementById('applications-empty').hidden = data.applications.length > 0;
  for (const a of data.applications) {
    const [label, cls] = STATUS[a.status] || [a.status, 'badge-neutral'];
    const badge = el('span', `badge ${cls}`, label);
    const statusCell = el('td');
    statusCell.append(badge);
    const link = el('a', 'manage-link', 'Review →');
    link.href = `/pages/admin/review.html?id=${a.id}`;
    link.setAttribute('aria-label', `Review ${a.referenceNo}, ${a.studentName}`);
    const action = el('td');
    action.append(link);
    const tr = el('tr');
    tr.append(
      el('td', 'col-name', a.referenceNo),
      el('td', 'col-muted', a.studentName),
      el('td', 'col-muted', a.departmentCode || '—'),
      el('td', 'col-muted', formatDate(a.submittedAt)),
      statusCell,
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
    total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${total} application${total === 1 ? '' : 's'}`;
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
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  try {
    const data = await api.get(`/api/admin/applications?${params}`);
    filters.page = data.page;
    render(data);
  } catch (error) {
    await showDialog({ title: 'Applications could not load.', message: error.message, confirmText: 'Close' });
  }
}

async function main() {
  await initPortal({ role: 'admin', active: 'applications' });

  // Filter choices: departments and terms.
  try {
    const [{ departments }, { terms }] = await Promise.all([
      api.get('/api/admin/departments'),
      api.get('/api/admin/sections/options'),
    ]);
    const dept = document.getElementById('filter-department');
    departments.forEach((d) => dept.append(new Option(d.code, d.id)));
    const term = document.getElementById('filter-term');
    terms.forEach((t) => term.append(new Option(t.label.replace('AY ', ''), t.id)));
    const current = terms.find((t) => t.isCurrent);
    if (current) {
      term.value = current.id;
      filters.termId = String(current.id);
    }
  } catch {
    // The queue still works with the current term.
  }

  // A status can be opened straight from a link, e.g. ?status=pending
  const asked = new URLSearchParams(window.location.search).get('status');
  if (asked && STATUS[asked]) filters.status = asked;

  document.getElementById('status-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-status]');
    if (!button) return;
    filters.status = button.dataset.status;
    filters.page = 1;
    load();
  });
  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());
  let timer;
  form.addEventListener('input', (event) => {
    if (event.target.name !== 'search') return;
    clearTimeout(timer);
    timer = setTimeout(() => { filters.search = event.target.value.trim(); filters.page = 1; load(); }, 300);
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'search') return;
    filters[event.target.name] = event.target.value;
    filters.page = 1;
    load();
  });

  await load();
}

main();