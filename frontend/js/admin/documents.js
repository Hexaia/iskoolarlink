// frontend/js/admin/documents.js
// Document verification (A05), as a review workspace (revision 5):
//   - four cards and the filters, as before
//   - LEFT: the requirements queue; each file has a checkbox, which can be
//     ticked once the file has been previewed
//   - RIGHT: a large preview of the chosen file, the three checks,
//     remarks, Verify / Request resubmission, and the file's history
//   - Previous / Next buttons and the ↑ ↓ keys move through the queue
//   - "Verify selected" verifies ONLY the ticked files, after the three
//     checks are confirmed for all of them (the server checks again that
//     each one was previewed and can still be verified)

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { setBusy } from '/js/core/forms.js';

const STATUS = {
  pending_verification: ['Pending verification', 'badge-pending'],
  verified: ['Verified', 'badge-verified'],
  needs_resubmission: ['Needs resubmission', 'badge-resubmission'],
};
const REVIEWABLE = ['pending', 'under_review'];
const BULK_MAX = 50;

// The queue opens on what needs attention: files waiting for verification.
const filters = { search: '', requirementId: '', status: 'pending_verification', departmentId: '', page: 1 };
let requirementsLoaded = false;
let docs = [];             // the files on this page
let current = -1;          // index of the file in the preview
let pageInfo = { page: 1, pageCount: 1 };
const selected = new Map(); // id -> "Student · Requirement · file", kept across pages

const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const formatDate = (iso) => new Date(iso).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' });
const formatWhen = (iso) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** A file can be ticked when it waits for verification, its application can be reviewed, and it was previewed. */
const canReview = (d) => d.status === 'pending_verification' && REVIEWABLE.includes(d.applicationStatus);
const selectable = (d) => canReview(d) && Boolean(d.previewedAt);
const labelOf = (d) => `${d.studentName} · ${d.requirementName} · ${d.originalName}`;

// ---------------- the list ----------------
function renderStats(s) {
  document.getElementById('stat-pending').textContent = formatNumber(s.pending || 0);
  document.getElementById('stat-pending-note').textContent =
    `Across ${s.pendingApplications || 0} application${s.pendingApplications === 1 ? '' : 's'}`;
  document.getElementById('stat-verified').textContent = formatNumber(s.verified || 0);
  document.getElementById('stat-resubmit').textContent = formatNumber(s.needsResubmission || 0);
  document.getElementById('stat-missing').textContent = formatNumber(s.notSubmitted || 0);
}

function renderList() {
  const list = document.getElementById('documents');
  list.replaceChildren();
  document.getElementById('documents-empty').hidden = docs.length > 0;
  docs.forEach((d, i) => {
    const li = el('li', `doc-item${i === current ? ' is-current' : ''}`);
    li.dataset.index = i;

    const box = el('input', 'doc-check');
    box.type = 'checkbox';
    box.checked = selected.has(d.id);
    box.disabled = !selectable(d);
    box.title = selectable(d) ? 'Select for “Verify selected”'
      : (!canReview(d) ? 'This file cannot be verified now' : 'Preview the file first');
    box.setAttribute('aria-label', `Select ${d.requirementName} of ${d.studentName}`);
    box.addEventListener('change', () => {
      if (box.checked) {
        if (selected.size >= BULK_MAX) { box.checked = false; return; }
        selected.set(d.id, labelOf(d));
      } else selected.delete(d.id);
      updateBulkBar();
    });

    const open = el('button', 'doc-item-open');
    open.type = 'button';
    open.setAttribute('aria-label', `Preview ${d.requirementName} of ${d.studentName}`);
    const [label, cls] = STATUS[d.status] || [d.status, 'badge-neutral'];
    const tags = el('span', 'doc-item-tags');
    tags.append(el('span', `badge ${cls}`, label));
    if (canReview(d) && !d.previewedAt) tags.append(el('span', 'doc-tag-unseen', 'Not previewed'));
    open.append(
      el('span', 'doc-item-name', `${d.studentName} · ${d.studentNumber}`),
      el('span', 'doc-item-req', d.requirementName),
      el('span', 'doc-item-date', `Uploaded ${formatDate(d.uploadedAt)}`),
      tags
    );
    open.addEventListener('click', () => show(i));
    li.append(box, open);
    list.append(li);
  });
  updateBulkBar();
}

function updateBulkBar() {
  const n = selected.size;
  document.getElementById('bulk-bar').hidden = n === 0;
  document.getElementById('bulk-count').textContent = `${n} file${n === 1 ? '' : 's'} selected`;
  document.getElementById('bulk-verify').textContent = `Verify selected (${n})`;
  const pageBox = document.getElementById('select-page');
  const usable = docs.filter(selectable);
  const ticked = usable.filter((d) => selected.has(d.id)).length;
  pageBox.disabled = usable.length === 0;
  pageBox.checked = usable.length > 0 && ticked === usable.length;
  pageBox.indeterminate = ticked > 0 && ticked < usable.length;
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
    b.addEventListener('click', () => { filters.page = target; load({ keep: false }); });
    nav.append(b);
  };
  add('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p += 1) add(String(p), p, { current: p === page, aria: `Page ${p}` });
  add('›', page + 1, { disabled: page === pageCount, aria: 'Next page' });
}

/**
 * Loads the current page. keep: stay on the same position (after a
 * decision the list may shrink, so the next file moves into place).
 */
async function load({ keep = true, showIndex = null } = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  let data;
  try {
    data = await api.get(`/api/admin/documents?${params}`);
  } catch (error) {
    await showDialog({ title: 'Documents could not load.', message: error.message, confirmText: 'Close' });
    return;
  }
  filters.page = data.page;
  pageInfo = { page: data.page, pageCount: data.pageCount };
  renderStats(data.stats || {});
  if (!requirementsLoaded && data.requirements) {
    const select = document.getElementById('filter-requirement');
    data.requirements.forEach((r) => select.append(new Option(r.name, r.id)));
    requirementsLoaded = true;
  }
  docs = data.documents;
  renderPager(data);

  let next = showIndex !== null ? showIndex : (keep ? current : 0);
  if (next >= docs.length) next = docs.length - 1;
  current = -1;
  renderList();
  if (next >= 0) show(next); else clearViewer();
}

// ---------------- the viewer ----------------
function clearViewer() {
  document.getElementById('viewer-empty').hidden = false;
  document.getElementById('viewer-body').hidden = true;
  document.getElementById('viewer-preview').replaceChildren();
}

function markPreviewed(d) {
  if (d.previewedAt) return;
  d.previewedAt = new Date().toISOString();
  renderList();
}

function show(index) {
  const d = docs[index];
  if (!d) return;
  current = index;
  document.querySelectorAll('.doc-item').forEach((li) => li.classList.toggle('is-current', Number(li.dataset.index) === index));
  const row = document.querySelector(`.doc-item[data-index="${index}"]`);
  if (row) row.scrollIntoView({ block: 'nearest' });

  document.getElementById('viewer-empty').hidden = true;
  document.getElementById('viewer-body').hidden = false;
  document.getElementById('viewer-title').textContent = d.requirementName;
  const [label] = STATUS[d.status] || [d.status];
  document.getElementById('viewer-meta').textContent =
    `${d.studentName} · ${d.studentNumber} · ${d.referenceNo} · ${d.originalName} · ${label}`;

  // The file: PDFs in the browser's own viewer, older image uploads as a picture.
  const url = `/api/admin/documents/${d.id}/file`;
  const preview = document.getElementById('viewer-preview');
  preview.replaceChildren();
  if (d.mimeType === 'application/pdf') {
    const frame = el('iframe');
    frame.title = `${d.requirementName} of ${d.studentName} (PDF)`;
    frame.addEventListener('load', () => markPreviewed(d));
    frame.src = url;
    preview.append(frame);
  } else {
    const img = el('img');
    img.alt = `${d.requirementName} of ${d.studentName}`;
    img.addEventListener('load', () => markPreviewed(d));
    img.src = url;
    preview.append(img);
  }
  document.getElementById('viewer-open').href = url;

  // Decision controls only when this file can be decided now.
  const form = document.getElementById('viewer-form');
  form.reset();
  document.getElementById('viewer-error').textContent = '';
  form.hidden = !canReview(d);
  const wait = document.getElementById('viewer-wait');
  wait.hidden = canReview(d) || d.status === 'verified';
  wait.textContent = d.status === 'needs_resubmission'
    ? `A new file was requested${d.remarks ? `: “${d.remarks}”` : ''}. You can review again after the student uploads it.`
    : 'Waiting for the student to resubmit their application. You can verify or return this file after they resubmit.';

  document.getElementById('prev-doc').disabled = index === 0 && pageInfo.page === 1;
  document.getElementById('next-doc').disabled = index === docs.length - 1 && pageInfo.page === pageInfo.pageCount;
  loadHistory(d);
}

async function loadHistory(d) {
  const list = document.getElementById('viewer-history');
  list.replaceChildren(el('li', 'doc-history-empty', 'Loading…'));
  let history;
  try {
    ({ history } = await api.get(`/api/admin/documents/${d.id}/history`));
  } catch {
    list.replaceChildren(el('li', 'doc-history-empty', 'The history could not load.'));
    return;
  }
  if (docs[current] !== d) return; // the admin already moved on
  list.replaceChildren();
  if (!history.length) list.append(el('li', 'doc-history-empty', 'No history yet.'));
  for (const h of history) {
    const li = el('li', `doc-history-item is-${h.type}`);
    const what = {
      uploaded: `Student uploaded ${h.fileName}`,
      verified: `Verified by ${h.reviewer}`,
      needs_resubmission: `New file requested by ${h.reviewer}`,
    }[h.type];
    li.append(el('span', 'doc-history-what', what), el('span', 'doc-history-when', formatWhen(h.at)));
    if (h.type !== 'uploaded' && !h.isThisFile) li.append(el('span', 'doc-history-file', `Earlier file: ${h.fileName}`));
    if (h.remarks) li.append(el('span', 'doc-history-remarks', `“${h.remarks}”`));
    list.append(li);
  }
}

async function move(step) {
  const target = current + step;
  if (target >= 0 && target < docs.length) { show(target); return; }
  // Past the end or start of this page: go to the next or previous page.
  if (step > 0 && pageInfo.page < pageInfo.pageCount) { filters.page += 1; await load({ showIndex: 0 }); }
  if (step < 0 && pageInfo.page > 1) { filters.page -= 1; await load({ showIndex: Number.MAX_SAFE_INTEGER }); }
}

async function decide(decision, button) {
  const d = docs[current];
  if (!d) return;
  const f = document.getElementById('viewer-form').elements;
  const error = document.getElementById('viewer-error');
  error.textContent = '';
  const checks = { nameMatches: f.nameMatches.checked, completeReadable: f.completeReadable.checked, authorizedIssuer: f.authorizedIssuer.checked };
  const remarks = f.remarks.value.trim();
  if (decision === 'verified' && !(checks.nameMatches && checks.completeReadable && checks.authorizedIssuer)) {
    error.textContent = 'Tick all three checks before verifying.';
    return;
  }
  if (decision === 'needs_resubmission' && remarks.length < 5) {
    error.textContent = 'Tell the student what to fix (at least 5 characters).';
    f.remarks.focus();
    return;
  }
  setBusy(button, true, 'Saving...');
  try {
    await api.post(`/api/admin/documents/${d.id}/review`, { decision, remarks: remarks || null, checks });
    selected.delete(d.id);
    // With the "Pending verification" filter the decided file leaves the
    // list, so the same position now holds the next file.
    await load({ showIndex: filters.status === 'pending_verification' ? current : current + 1 });
  } catch (err) {
    error.textContent = err.message;
  } finally {
    setBusy(button, false);
  }
}

// ---------------- verify selected ----------------
const bulkDialog = document.getElementById('bulk-dialog');
const bulkForm = document.getElementById('bulk-form');

function openBulk() {
  if (!selected.size) return;
  bulkForm.reset();
  document.getElementById('bulk-error').textContent = '';
  const list = document.getElementById('bulk-list');
  list.replaceChildren(...[...selected.values()].map((label) => el('li', '', label)));
  document.getElementById('bulk-submit').textContent = `Verify ${selected.size} file${selected.size === 1 ? '' : 's'}`;
  openStaticDialog(bulkDialog);
}

async function submitBulk(event) {
  event.preventDefault();
  const f = bulkForm.elements;
  const checks = { nameMatches: f.nameMatches.checked, completeReadable: f.completeReadable.checked, authorizedIssuer: f.authorizedIssuer.checked };
  const error = document.getElementById('bulk-error');
  if (!(checks.nameMatches && checks.completeReadable && checks.authorizedIssuer)) {
    error.textContent = 'Tick all three checks to confirm them for every listed file.';
    return;
  }
  const button = document.getElementById('bulk-submit');
  setBusy(button, true, 'Verifying...');
  try {
    const result = await api.post('/api/admin/documents/bulk-verify', { documentIds: [...selected.keys()], checks });
    bulkDialog.close();
    selected.clear();
    await load({ keep: true });
    await showDialog({
      title: `${result.verified} file${result.verified === 1 ? '' : 's'} verified.`,
      message: 'Each file has its own review record in its history and in the Audit Log. Files you did not tick were not changed.',
      confirmText: 'Done',
    });
  } catch (err) {
    error.textContent = err.message;
  } finally {
    setBusy(button, false);
  }
}

// ---------------- start ----------------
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
    timer = setTimeout(() => { filters.search = event.target.value.trim(); filters.page = 1; load({ keep: false }); }, 300);
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'search') return;
    filters[event.target.name] = event.target.value;
    filters.page = 1;
    load({ keep: false });
  });

  document.getElementById('prev-doc').addEventListener('click', () => move(-1));
  document.getElementById('next-doc').addEventListener('click', () => move(1));
  document.getElementById('viewer-verify').addEventListener('click', (e) => decide('verified', e.currentTarget));
  document.getElementById('viewer-resubmit').addEventListener('click', (e) => decide('needs_resubmission', e.currentTarget));
  document.getElementById('select-page').addEventListener('change', (event) => {
    for (const d of docs.filter(selectable)) {
      if (event.target.checked && selected.size < BULK_MAX) selected.set(d.id, labelOf(d));
      else if (!event.target.checked) selected.delete(d.id);
    }
    renderList();
  });
  document.getElementById('bulk-verify').addEventListener('click', openBulk);
  document.getElementById('bulk-clear').addEventListener('click', () => { selected.clear(); renderList(); });
  bulkForm.addEventListener('submit', submitBulk);

  // ↑ / ↓ move through the queue, except while typing or in a dialog.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (document.querySelector('dialog[open]')) return;
    if (event.target.closest('input, textarea, select')) return;
    event.preventDefault();
    move(event.key === 'ArrowDown' ? 1 : -1);
  });

  await load({ keep: false });
}

main();