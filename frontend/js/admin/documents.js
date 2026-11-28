// frontend/js/admin/documents.js
// Document verification (A05): four cards, filters and the requirements
// queue. "Preview →" opens the shared Document review dialog.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { openDocumentReview } from '/js/admin/document-review.js';

const STATUS = {
  pending_verification: ['Pending Verification', 'badge-pending'],
  verified: ['Verified', 'badge-verified'],
  needs_resubmission: ['Needs Resubmission', 'badge-resubmission'],
};
const REVIEWABLE = ['pending', 'under_review'];

// The queue opens on what needs attention: files waiting for verification.
const filters = { search: '', requirementId: '', status: 'pending_verification', departmentId: '', page: 1 };
let requirementsLoaded = false;

const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const formatDate = (iso) => new Date(iso).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function render(data) {
  const s = data.stats;
  document.getElementById('stat-pending').textContent = formatNumber(s.pending || 0);
  document.getElementById('stat-pending-note').textContent =
    `Across ${s.pendingApplications || 0} application${s.pendingApplications === 1 ? '' : 's'}`;
  document.getElementById('stat-verified').textContent = formatNumber(s.verified || 0);
  document.getElementById('stat-resubmit').textContent = formatNumber(s.needsResubmission || 0);
  document.getElementById('stat-missing').textContent = formatNumber(s.notSubmitted || 0);

  // Fill the document-type filter once.
  if (!requirementsLoaded && data.requirements) {
    const select = document.getElementById('filter-requirement');
    data.requirements.forEach((r) => select.append(new Option(r.name, r.id)));
    requirementsLoaded = true;
  }

  const body = document.getElementById('documents');
  body.replaceChildren();
  document.getElementById('documents-empty').hidden = data.documents.length > 0;
  for (const d of data.documents) {
    const [label, cls] = STATUS[d.status] || [d.status, 'badge-neutral'];
    const statusCell = el('td');
    statusCell.append(el('span', `badge ${cls}`, label));
    const preview = el('button', 'manage-link', 'Preview →');
    preview.type = 'button';
    preview.setAttribute('aria-label', `Preview ${d.requirementName} of ${d.studentName}`);
    preview.addEventListener('click', () => openDocumentReview(d, {
      subtitle: `${d.studentName} · ${d.referenceNo}`,
      canReview: REVIEWABLE.includes(d.applicationStatus),
      onDone: load,
    }));
    const action = el('td');
    action.append(preview);
    const tr = el('tr');
    tr.append(
      el('td', 'col-name', `${d.studentName} · ${d.studentNumber}`),
      el('td', 'col-muted', d.requirementName),
      el('td', 'col-muted', formatDate(d.uploadedAt)),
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
    total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${total} document${total === 1 ? '' : 's'}`;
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
    const data = await api.get(`/api/admin/documents?${params}`);
    filters.page = data.page;
    render(data);
  } catch (error) {
    await showDialog({ title: 'Documents could not load.', message: error.message, confirmText: 'Close' });
  }
}

async function main() {
  await initPortal({ role: 'admin', active: 'documents' });
  try {
    const { departments } = await api.get('/api/admin/departments');
    const dept = document.getElementById('filter-department');
    departments.forEach((d) => dept.append(new Option(d.code, d.id)));
  } catch {
    // The department filter is optional.
  }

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