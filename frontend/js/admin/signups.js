// frontend/js/admin/signups.js
// Sign-up requests (administrator): students who signed up and verified
// their email. Review each one against the official record, then approve
// once (or reject with a reason). If the details don't match, ask the
// student for ONE proof document and approve after checking it. Matched
// requests with no notes can be approved in bulk. Every rule is checked
// again by the server.

import { initPortal } from '/js/core/layout.js';
import { renderStudentTabs } from '/js/admin/students-tabs.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy } from '/js/core/forms.js';

const $ = (id) => document.getElementById(id);
const PAGE_SIZE = 25;

const MATCH = {
  matched: ['Matched', 'badge-approved'],
  mismatch: ['Doesn\'t match', 'badge-compliance'],
  not_found: ['Not in records', 'badge-pending'],
  blocked: ['Can\'t approve', 'badge-rejected'],
};
const HEADS = {
  open: ['', 'Submitted', 'Name', 'Number', 'Type', 'Records check', ''],
  approved: ['Approved', 'Name', 'Number', 'Type', 'Email', ''],
  rejected: ['Rejected', 'Name', 'Number', 'Type', 'Email', ''],
};

const state = { view: 'open', q: '', type: '', match: '', page: 1 };
let rows = [];
const selected = new Set();
let rejectIds = [];     // what the reject dialog will reject
let reviewing = null;   // request open in the review dialog

// ---------------- helpers ----------------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
const MANILA = { timeZone: 'Asia/Manila' };
const formatDate = (ymd) => (ymd ? new Date(`${ymd}T00:00:00+08:00`).toLocaleDateString('en-PH', { ...MANILA, dateStyle: 'medium' }) : '—');
const formatDateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-PH', { ...MANILA, dateStyle: 'medium', timeStyle: 'short' }) : '—');

function matchBadge(r) {
  const [label, badge] = MATCH[r.matchResult] || ['Not checked', 'badge-neutral'];
  const wrap = el('span', 'signup-check');
  wrap.append(el('span', `badge ${badge}`, label));
  if (r.matchResult === 'matched' && r.flagCount) wrap.append(el('span', 'signup-notes', `${r.flagCount} note${r.flagCount === 1 ? '' : 's'}`));
  if (r.hasProof) wrap.append(el('span', 'badge badge-review', 'Proof uploaded'));
  else if (r.proofRequested) wrap.append(el('span', 'signup-notes', 'Waiting for proof'));
  return wrap;
}

async function showError(error, title = 'Something went wrong.') {
  await showDialog({ title, message: error.message, confirmText: 'Close' });
}

// ---------------- the list ----------------
function updateBulkBar() {
  const n = selected.size;
  $('selected-count').textContent = `${n} selected`;
  $('bulk-approve').disabled = n === 0;
  $('bulk-reject').disabled = n === 0;
  $('bulk-approve').textContent = n ? `Approve selected (${n})` : 'Approve selected';
}

function renderRow(r) {
  const tr = el('tr');
  const cell = (content, className) => {
    const td = el('td', className);
    if (content instanceof Node) td.append(content); else td.textContent = content;
    tr.append(td);
  };
  if (state.view === 'open') {
    const box = el('input');
    box.type = 'checkbox';
    box.disabled = !r.bulkEligible;
    box.checked = selected.has(r.id);
    box.setAttribute('aria-label', r.bulkEligible ? `Select ${r.name}` : `${r.name}: review individually`);
    box.title = r.bulkEligible ? '' : 'Review individually';
    box.addEventListener('change', () => {
      if (box.checked) selected.add(r.id); else selected.delete(r.id);
      updateBulkBar();
    });
    cell(box, 'signup-check-cell');
    cell(formatDateTime(r.submittedAt), 'col-muted');
  } else {
    cell(formatDateTime(r.decidedAt), 'col-muted');
  }
  cell(r.name);
  cell(r.idNumber, 'col-number');
  cell(r.typeLabel, 'col-muted');
  if (state.view === 'open') cell(matchBadge(r));
  else cell(r.email, 'col-muted');
  const review = el('button', 'manage-link', state.view === 'open' ? 'Review →' : 'View');
  review.type = 'button';
  review.setAttribute('aria-label', `Review ${r.name}`);
  review.addEventListener('click', () => openReview(r.id));
  cell(review);
  return tr;
}

function renderPager({ total, page, pages }) {
  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  $('pager-count').textContent = total === 0 ? 'Showing 0 requests' : `Showing ${from}–${to} of ${total} request${total === 1 ? '' : 's'}`;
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

let loadId = 0;
async function load() {
  const id = ++loadId;
  const params = new URLSearchParams({ view: state.view, page: String(state.page) });
  if (state.q) params.set('q', state.q);
  if (state.type) params.set('type', state.type);
  if (state.match && state.view === 'open') params.set('match', state.match);
  let data;
  try {
    data = await api.get(`/api/admin/signups?${params}`);
  } catch (error) {
    await showError(error, 'The requests could not load.');
    return;
  }
  if (id !== loadId) return;
  rows = data.requests;
  for (const view of ['open', 'approved', 'rejected']) $(`count-${view}`).textContent = `(${data.counts[view]})`;
  $('signup-head').replaceChildren(...HEADS[state.view].map((h, i) => {
    const th = el('th', '', h);
    th.scope = 'col';
    if (!h) th.append(el('span', 'visually-hidden', i === 0 && state.view === 'open' ? 'Select' : 'Action'));
    return th;
  }));
  $('signups').replaceChildren(...rows.map(renderRow));
  const empty = $('signups-empty');
  empty.hidden = rows.length > 0;
  empty.textContent = state.view === 'open' && !state.q && !state.type && !state.match
    ? 'No sign-ups are waiting. New ones appear here after the student verifies their email.'
    : 'No matching requests.';
  renderPager(data);
  updateBulkBar();
}

function selectView(view) {
  state.view = view;
  state.page = 1;
  selected.clear();
  document.querySelectorAll('.records-tabs [role="tab"]').forEach((tab) => {
    const on = tab.dataset.view === view;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  });
  $('signup-panel').setAttribute('aria-labelledby', `tab-${view}`);
  $('bulk-bar').hidden = view !== 'open';
  $('filter-match').hidden = view !== 'open';
  load();
}

// ---------------- review one ----------------
function compareRow(label, typed, recorded, same) {
  const tr = el('tr');
  tr.append(el('th', '', label), el('td', '', typed || '—'), el('td', '', recorded || '—'));
  const mark = el('td', `signup-same ${same === true ? 'is-same' : same === false ? 'is-different' : ''}`,
    same === true ? '✓ Same' : same === false ? '✗ Different' : '');
  tr.append(mark);
  tr.firstChild.scope = 'row';
  return tr;
}

async function openReview(id) {
  let data;
  try {
    data = await api.get(`/api/admin/signups/${id}`);
  } catch (error) {
    await showError(error, 'The request could not open.');
    return;
  }
  reviewing = data.request;
  const r = data.request;
  const rec = data.record;
  const f = data.fields || {};

  $('review-title').textContent = r.name;
  $('review-meta').textContent = `${r.typeLabel} · ${r.idNumber} · submitted ${formatDateTime(r.submittedAt)}`;
  const result = $('review-result');
  result.replaceChildren();
  const [label, badge] = MATCH[r.matchResult] || ['Not checked yet', 'badge-neutral'];
  const line = el('p', 'signup-result');
  line.append(el('span', `badge ${badge}`, label), document.createTextNode(` ${{
    matched: 'The number, last name and birth date match the record.',
    mismatch: 'The number was found, but the last name or birth date is different.',
    not_found: 'This number is not in the official records yet. Import or add the record, then press Check again.',
    blocked: 'This request must not be approved. See the notes below.',
  }[r.matchResult] || 'Press Check again to compare it with the records.'}`));
  result.append(line);

  $('record-head').textContent = rec ? rec.kind : 'Official record';
  const middleSame = r.middleName && rec && rec.middleName ? f.middleName : undefined;
  $('compare-rows').replaceChildren(
    compareRow(r.requestType === 'freshman' ? 'Control number' : 'Student number', r.idNumber, rec && rec.number, rec ? true : undefined),
    compareRow('Last name', r.lastName, rec && rec.lastName, rec ? f.lastName : undefined),
    compareRow('First name', r.firstName, rec && rec.firstName, rec ? f.firstName : undefined),
    compareRow('Middle name', r.middleName, rec && rec.middleName, middleSame),
    compareRow('Birth date', formatDate(r.birthDate), rec && formatDate(rec.birthDate), rec ? f.birthDate : undefined),
    compareRow('Program', '', rec && rec.programCode, undefined),
  );

  $('review-flags').replaceChildren(...data.flags.map((text) => el('li', '', text)));
  $('review-flags').hidden = data.flags.length === 0;

  // Proof document (only for sign-ups that didn't match).
  const proof = $('review-proof');
  proof.hidden = !r.proofRequestedAt && data.documents.length === 0;
  $('proof-status').textContent = data.documents.length
    ? 'Open the file and compare it with the details above.'
    : `Upload link sent ${formatDateTime(r.proofRequestedAt)}${r.proofNote ? ` with the note: "${r.proofNote}"` : ''}. Nothing uploaded yet.`;
  $('proof-files').replaceChildren(...data.documents.map((d) => {
    const li = el('li');
    const link = el('a', '', `${d.kindLabel}: ${d.name}`);
    link.href = `/api/admin/signups/${r.id}/documents/${d.id}/file`;
    link.target = '_blank';
    link.rel = 'noopener';
    li.append(link, el('span', 'col-muted', ` · uploaded ${formatDateTime(d.uploadedAt)}`));
    return li;
  }));

  const facts = $('review-facts');
  facts.replaceChildren();
  const fact = (k, v) => facts.append(el('dt', '', k), el('dd', '', v || '—'));
  fact('Email (verified)', r.email);
  fact('Privacy notice', `Agreed ${formatDateTime(r.agreedAt)}`);
  if (r.status === 'approved' || r.status === 'rejected') {
    fact(r.status === 'approved' ? 'Approved' : 'Rejected', `${formatDateTime(r.decidedAt)}${r.decidedBy ? ` by ${r.decidedBy}` : ''}`);
    if (r.decisionReason) fact('Reason', r.decisionReason);
  }

  const actions = $('review-actions');
  actions.replaceChildren();
  const button = (text, className, onClick) => {
    const b = el('button', `btn ${className}`, text);
    b.type = 'button';
    b.addEventListener('click', () => onClick(b));
    actions.append(b);
    return b;
  };
  if (r.status === 'pending_review' || r.status === 'needs_documents') {
    button('Check again', 'btn-secondary', recheck);
    if (r.matchResult && r.matchResult !== 'matched' && r.matchResult !== 'blocked') {
      button(r.proofRequested ? 'Send link again' : 'Ask for proof', 'btn-secondary', openProof);
    }
    button('Reject', 'btn-secondary', () => openReject([r.id], r.name));
    const approve = button('Approve', 'btn-primary', r.needsProofCheck ? openApproveWithProof : approveOne);
    approve.disabled = !r.approvable;
    if (!r.approvable) {
      approve.title = r.matchResult === 'blocked'
        ? 'This request can\'t be approved.'
        : 'Approve when it matches the records, or after the student uploads a proof document.';
    }
  } else {
    const close = button('Close', 'btn-secondary', () => $('review-dialog').close());
    close.dataset.dialogClose = '';
  }
  openStaticDialog($('review-dialog'));
}

async function recheck(buttonEl) {
  setBusy(buttonEl, true, 'Checking...');
  try {
    await api.post(`/api/admin/signups/${reviewing.id}/recheck`);
    await openReview(reviewing.id);
    load();
  } catch (error) {
    await showError(error, 'It could not be checked.');
  } finally {
    setBusy(buttonEl, false);
  }
}

async function approveOne(buttonEl) {
  const r = reviewing;
  const yes = await showDialog({
    title: `Approve ${r.name}?`,
    message: r.requestType === 'freshman'
      ? 'An applicant account will be created. They sign in with their control number or email; their student number is given when their enrollment is approved.'
      : 'Their student account will be created (or reopened) and an approval email sent.',
    confirmText: 'Approve',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  setBusy(buttonEl, true, 'Approving...');
  try {
    const result = await api.post(`/api/admin/signups/${r.id}/approve`);
    $('review-dialog').close();
    selected.delete(r.id);
    await showDialog({
      title: result.restored ? 'Account reopened.' : 'Account created.',
      message: `${r.name} can now sign in. An email was sent to ${r.email}.`,
      confirmText: 'Done',
    });
    load();
  } catch (error) {
    setBusy(buttonEl, false);
    await showError(error, 'It was not approved.');
  }
}

// ---------------- proof document ----------------
function openProof() {
  const r = reviewing;
  const form = $('proof-form');
  form.reset();
  clearFieldErrors(form);
  $('proof-dialog-text').textContent = `${r.name} will get an email with a private link to upload ${r.requestType === 'freshman'
    ? 'a proof of admission' : 'their school ID or COR'}. The link works for a few days. A new link replaces the old one.`;
  $('review-dialog').close();
  openStaticDialog($('proof-dialog'));
  $('proof-note').focus();
}

$('proof-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const button = $('proof-submit');
  setBusy(button, true, 'Sending...');
  try {
    await api.post(`/api/admin/signups/${reviewing.id}/request-proof`, { note: $('proof-note').value.trim() });
    $('proof-dialog').close();
    await showDialog({ title: 'Upload link sent.', message: `${reviewing.name} was emailed at ${reviewing.email}.`, confirmText: 'Done' });
    load();
  } catch (error) {
    if (error.details && error.details.note) showFieldErrors(form, error.details);
    else await showError(error, 'The link was not sent.');
  } finally {
    setBusy(button, false);
  }
});

function openApproveWithProof() {
  const form = $('approve-proof-form');
  form.reset();
  clearFieldErrors(form);
  $('review-dialog').close();
  openStaticDialog($('approve-proof-dialog'));
}

$('approve-proof-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  if (!$('proof-checked').checked) {
    showFieldErrors(form, { proofChecked: 'Tick the box to confirm you checked the document.' });
    return;
  }
  const r = reviewing;
  const button = $('approve-proof-submit');
  setBusy(button, true, 'Approving...');
  try {
    const result = await api.post(`/api/admin/signups/${r.id}/approve`, { proofChecked: true });
    $('approve-proof-dialog').close();
    await showDialog({
      title: result.restored ? 'Account reopened.' : 'Account created.',
      message: `${r.name} can now sign in. An email was sent to ${r.email}.`,
      confirmText: 'Done',
    });
    load();
  } catch (error) {
    await showError(error, 'It was not approved.');
  } finally {
    setBusy(button, false);
  }
});

// ---------------- reject (one or many) ----------------
function openReject(ids, name) {
  rejectIds = ids;
  const form = $('reject-form');
  form.reset();
  clearFieldErrors(form);
  $('reject-title').textContent = ids.length === 1 ? 'Reject sign-up' : `Reject ${ids.length} sign-ups`;
  $('reject-text').textContent = ids.length === 1
    ? `${name} will get an email with your reason. No account is created and their chosen password is deleted.`
    : 'Each student will get an email with this reason. No accounts are created and their chosen passwords are deleted.';
  if ($('review-dialog').open) $('review-dialog').close();
  openStaticDialog($('reject-dialog'));
  $('reject-reason').focus();
}

$('reject-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFieldErrors(form);
  const reason = $('reject-reason').value.trim();
  if (reason.length < 5) {
    showFieldErrors(form, { reason: 'Give a reason of at least 5 characters. The student will see it.' });
    $('reject-reason').focus();
    return;
  }
  const button = $('reject-submit');
  setBusy(button, true, 'Rejecting...');
  try {
    if (rejectIds.length === 1) await api.post(`/api/admin/signups/${rejectIds[0]}/reject`, { reason });
    else {
      const result = await api.post('/api/admin/signups/bulk-reject', { ids: rejectIds, reason });
      if (result.skipped.length) {
        await showDialog({ title: `${result.rejected} rejected, ${result.skipped.length} skipped.`, message: result.skipped.map((s) => s.reason).join(' '), confirmText: 'OK' });
      }
    }
    rejectIds.forEach((id) => selected.delete(id));
    $('reject-dialog').close();
    load();
  } catch (error) {
    if (error.details && error.details.reason) showFieldErrors(form, error.details);
    else await showError(error, 'It was not rejected.');
  } finally {
    setBusy(button, false);
  }
});

// ---------------- bulk ----------------
$('select-matched').addEventListener('click', () => {
  rows.filter((r) => r.bulkEligible).forEach((r) => selected.add(r.id));
  $('signups').replaceChildren(...rows.map(renderRow));
  updateBulkBar();
});

$('bulk-approve').addEventListener('click', async () => {
  const ids = [...selected];
  const yes = await showDialog({
    title: `Approve ${ids.length} sign-up request${ids.length === 1 ? '' : 's'}?`,
    message: 'Accounts will be created and approval emails sent. Only requests that fully match the records are included.',
    confirmText: 'Approve',
    cancelText: 'Cancel',
  });
  if (!yes) return;
  const button = $('bulk-approve');
  setBusy(button, true, 'Approving...');
  try {
    const result = await api.post('/api/admin/signups/bulk-approve', { ids });
    selected.clear();
    await showDialog({
      title: `${result.approved} approved${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.`,
      message: result.skipped.length
        ? `Skipped: ${result.skipped.map((s) => s.reason).join(' ')}`
        : 'Each student was emailed that their account is ready.',
      confirmText: 'Done',
    });
  } catch (error) {
    await showError(error, 'The requests were not approved.');
  } finally {
    setBusy(button, false);
    load();
  }
});

$('bulk-reject').addEventListener('click', () => openReject([...selected]));

// ---------------- start ----------------
async function main() {
  await initPortal({ role: 'admin', active: 'students' });
  renderStudentTabs('signups');
  document.querySelectorAll('.records-tabs [role="tab"]').forEach((tab) => {
    tab.addEventListener('click', () => selectView(tab.dataset.view));
  });
  let timer;
  $('filter-search').addEventListener('input', (event) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = event.target.value.trim(); state.page = 1; load(); }, 300);
  });
  $('filters').addEventListener('submit', (event) => event.preventDefault());
  $('filter-type').addEventListener('change', (event) => { state.type = event.target.value; state.page = 1; load(); });
  $('filter-match').addEventListener('change', (event) => { state.match = event.target.value; state.page = 1; load(); });

  selectView('open');
}

main();