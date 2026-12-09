// frontend/js/admin/users.js
// User management (A09):
//   - the Portal accounts table, with search, filters and pages
//   - "+ Invite user" (INVITE dialog) for students and administrators
//   - "Manage →" panel: resend / revoke an invitation,
//     deactivate / reactivate an account (a reason is required)
// Every action is checked again by the server; this page only asks.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog, openStaticDialog } from '/js/core/dialog.js';
import { showFieldErrors, clearFieldErrors, setBusy, gateSubmit } from '/js/core/forms.js';

const ROLE_LABEL = { admin: 'Administrator', student: 'Student' };
const STATUS_LABEL = { active: 'Active', invited: 'Invited', deactivated: 'Deactivated' };
const LINK_LABEL = {
  pending: 'Waiting to be accepted',
  accepted: 'Accepted',
  revoked: 'Revoked (the link no longer works)',
  expired: 'Expired (the link no longer works)',
};

const filters = { search: '', role: '', status: '', page: 1 };
let myUserId = null;
let currentAccountId = null; // the account open in the Manage panel

// ---------------- small helpers ----------------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const MANILA = { timeZone: 'Asia/Manila' };
const dayKey = (date) => date.toLocaleDateString('en-CA', MANILA); // "2026-11-26"

function formatDateTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-PH', { ...MANILA, dateStyle: 'medium', timeStyle: 'short' });
}

/** "Today, 9:42 AM", "Yesterday", "Nov 20, 2026" or "Never". */
function lastActive(iso) {
  if (!iso) return 'Never';
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  if (dayKey(date) === dayKey(today)) {
    return `Today, ${date.toLocaleTimeString('en-PH', { ...MANILA, hour: 'numeric', minute: '2-digit' })}`;
  }
  if (dayKey(date) === dayKey(yesterday)) return 'Yesterday';
  return date.toLocaleDateString('en-PH', { ...MANILA, month: 'short', day: 'numeric', year: 'numeric' });
}

function statusWord(status) {
  const span = el('span', 'status-word', STATUS_LABEL[status] || status);
  span.dataset.status = status;
  return span;
}

/** Shows server errors: red text under fields, or a pop-up. */
async function showError(error, form) {
  if (form && error.details && Object.keys(error.details).length) {
    const first = showFieldErrors(form, error.details);
    if (first) first.focus();
    // Errors for fields that aren't in this form still need to be seen.
    const unknown = Object.keys(error.details).filter((name) => !form.elements.namedItem(name));
    if (!unknown.length) return;
  }
  await showDialog({ title: 'That didn’t work.', message: error.message, confirmText: 'Close' });
}

// ---------------- accounts table ----------------
function renderAccounts(data) {
  const body = document.getElementById('accounts');
  body.replaceChildren();
  document.getElementById('accounts-empty').hidden = data.accounts.length > 0;

  for (const account of data.accounts) {
    const tr = document.createElement('tr');

    const name = el('td', 'col-name', account.name);
    if (account.id === myUserId) name.append(el('span', 'account-you', '(you)'));

    const idCell = el('td', 'col-muted', account.role === 'student' ? account.studentNumber : account.email);
    const role = el('td', 'col-muted', ROLE_LABEL[account.role]);
    const active = el('td', 'col-muted', account.status === 'invited' ? 'Not yet' : lastActive(account.lastLoginAt));

    const status = el('td');
    status.append(statusWord(account.status));

    const action = el('td');
    const manage = el('button', 'manage-link', 'Manage →');
    manage.type = 'button';
    manage.setAttribute('aria-label', `Manage ${account.name}`);
    manage.addEventListener('click', () => openManage(account.id));
    action.append(manage);

        // Deactivated accounts come last (the server sorts them) and look gray (revision 8).
    if (account.status === 'deactivated') tr.classList.add('row-muted');
    tr.append(name, idCell, role, active, status, action);
    body.append(tr);
  }
  renderPager(data);
}

function renderPager({ total, page, pageCount, pageSize }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  document.getElementById('pager-count').textContent =
    total === 0 ? 'Showing 0 records' : `Showing ${from}–${to} of ${total} record${total === 1 ? '' : 's'}`;

  const nav = document.getElementById('pager-pages');
  nav.replaceChildren();
  if (pageCount <= 1) return;

  const addButton = (label, target, { current = false, disabled = false, aria } = {}) => {
    const button = el('button', '', label);
    button.type = 'button';
    button.disabled = disabled;
    if (aria) button.setAttribute('aria-label', aria);
    if (current) button.setAttribute('aria-current', 'page');
    button.addEventListener('click', () => {
      filters.page = target;
      loadAccounts();
    });
    nav.append(button);
  };

  addButton('‹', page - 1, { disabled: page === 1, aria: 'Previous page' });
  // Show up to 5 page numbers around the current page.
  const start = Math.max(1, Math.min(page - 2, pageCount - 4));
  for (let p = start; p <= Math.min(pageCount, start + 4); p += 1) {
    addButton(String(p), p, { current: p === page, aria: `Page ${p}` });
  }
  addButton('›', page + 1, { disabled: page === pageCount, aria: 'Next page' });
}

async function loadAccounts() {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  try {
    const data = await api.get(`/api/admin/users?${params}`);
    filters.page = data.page; // the server may correct a page that no longer exists
    renderAccounts(data);
  } catch (error) {
    await showError(error);
  }
}

function setupFilters() {
  const form = document.getElementById('filters');
  form.addEventListener('submit', (event) => event.preventDefault());

  let timer;
  document.getElementById('filter-search').addEventListener('input', (event) => {
    clearTimeout(timer);
    timer = setTimeout(() => {          // wait until typing pauses
      filters.search = event.target.value.trim();
      filters.page = 1;
      loadAccounts();
    }, 300);
  });
  for (const id of ['filter-role', 'filter-status']) {
    document.getElementById(id).addEventListener('change', (event) => {
      filters[event.target.name] = event.target.value;
      filters.page = 1;
      loadAccounts();
    });
  }
}

// ---------------- invite ----------------
const inviteDialog = document.getElementById('invite-dialog');
const inviteForm = document.getElementById('invite-form');
// "Send invitation" stays gray until the form is complete (revision 8).
const inviteGate = gateSubmit(inviteForm, document.getElementById('invite-submit'), {
  checks: [
    ['Student ID in the format 2025-00142', () => {
      const typed = inviteForm.elements.studentNumber.value.trim();
      return inviteForm.elements.role.value !== 'student' || !typed || /^\d{4}-?\d{5}$/.test(typed);
    }],
  ],
});

/** Shows only the fields that belong to the chosen role. */
function syncInviteRole() {
  const role = inviteForm.elements.role.value;
  inviteForm.querySelectorAll('[data-for-role]').forEach((field) => {
    field.hidden = field.dataset.forRole !== role;
  });
}

function openInvite() {
  inviteForm.reset();
  clearFieldErrors(inviteForm);
  syncInviteRole();
  inviteGate.refresh();
  openStaticDialog(inviteDialog);
  inviteForm.elements.role.focus();
}

async function submitInvite(event) {
  event.preventDefault();
  clearFieldErrors(inviteForm);
  const f = inviteForm.elements;
  const role = f.role.value;

  // Quick checks in the browser (the server checks everything again).
  const missing = {};
  if (!f.firstName.value.trim()) missing.firstName = 'First name is required.';
  if (!f.lastName.value.trim()) missing.lastName = 'Last name is required.';
  if (!f.email.value.trim()) missing.email = 'Email address is required.';
  else if (!f.email.validity.valid) missing.email = 'Enter a valid email address.';
  if (Object.keys(missing).length) {
    showFieldErrors(inviteForm, missing).focus();
    return;
  }

  const payload = {
    role,
    firstName: f.firstName.value.trim(),
    lastName: f.lastName.value.trim(),
    email: f.email.value.trim(),
  };
  if (role === 'student') {
    payload.middleName = f.middleName.value.trim();
    payload.studentNumber = f.studentNumber.value.trim();
  } else {
    payload.positionTitle = f.positionTitle.value.trim();
  }

  const button = document.getElementById('invite-submit');
  setBusy(button, true, 'Sending...');
  try {
    const { invitation } = await api.post('/api/admin/invitations', payload);
    inviteDialog.close();
    const who = `${payload.firstName} ${payload.lastName}`;
    const idLine = role === 'student' ? ` Their Student ID is ${invitation.studentNumber}.` : '';
    await showDialog({
      title: 'Invitation sent.',
      message: invitation.emailDelivered
        ? `${who} will receive an email with a link to set their password.${idLine} The link expires ${formatDateTime(invitation.expiresAt)}.`
        : `${who} was invited.${idLine} Email is in test mode, so the invitation link was printed in the server terminal instead of being emailed. It expires ${formatDateTime(invitation.expiresAt)}.`,
      confirmText: 'Done',
    });
    filters.page = 1;
    await loadAccounts();
  } catch (error) {
    await showError(error, inviteForm);
  } finally {
    setBusy(button, false);
  }
}

// ---------------- manage ----------------
const manageDialog = document.getElementById('manage-dialog');

function addFact(list, label, value) {
  list.append(el('dt', '', label), el('dd', '', value || '—'));
}

function actionButton(label, className, onClick) {
  const button = el('button', `btn ${className}`, label);
  button.type = 'button';
  button.addEventListener('click', () => onClick(button));
  return button;
}

async function openManage(userId) {
  currentAccountId = userId;
  if (!manageDialog.open) openStaticDialog(manageDialog);
  document.getElementById('manage-title').textContent = 'Loading…';
  document.getElementById('manage-facts').replaceChildren();
  document.getElementById('manage-history').replaceChildren();
  document.getElementById('manage-actions').replaceChildren();
  document.getElementById('manage-note').hidden = true;

  let data;
  try {
    data = await api.get(`/api/admin/users/${userId}`);
  } catch (error) {
    manageDialog.close();
    await showError(error);
    return;
  }
  renderManage(data);
}

function renderManage({ account, invitation, history, twoFactor, agreements }) {
  const isMe = account.id === myUserId;
  document.getElementById('manage-title').textContent = account.name;

  const facts = document.getElementById('manage-facts');
  facts.replaceChildren();
  addFact(facts, 'Role', account.role === 'admin' && account.positionTitle
    ? `Administrator · ${account.positionTitle}` : ROLE_LABEL[account.role]);
  addFact(facts, 'Email', account.email);
  if (account.role === 'student') addFact(facts, 'Student ID', account.studentNumber);
  const statusDd = el('dd');
  statusDd.append(statusWord(account.status));
  if (account.isLocked) statusDd.append(document.createTextNode(' · temporarily locked after failed sign-ins'));
  facts.append(el('dt', '', 'Status'), statusDd);
  addFact(facts, 'Last active', account.status === 'invited' ? 'Not yet' : lastActive(account.lastLoginAt));
  if (account.status !== 'invited' && twoFactor) {
    addFact(facts, 'Recovery codes', twoFactor.total === 0
      ? 'None yet (a set is created at the next sign-in)'
      : `${twoFactor.remaining} of ${twoFactor.total} left`);
  }
  if (account.status === 'invited' && invitation) {
    addFact(facts, 'Invitation link', LINK_LABEL[invitation.status] || invitation.status);
    if (invitation.status === 'pending') addFact(facts, 'Link expires', formatDateTime(invitation.expiresAt));
  }
    if (account.status !== 'invited' && agreements) {
    // Newest acceptance first (User Agreement and Data Privacy Notice).
    const latest = agreements[0];
    addFact(facts, 'Agreement', latest
      ? `Version ${latest.versionLabel} accepted ${formatDateTime(latest.acceptedAt)}`
      : 'Not yet accepted');
  }
  addFact(facts, 'Created', `${formatDateTime(account.createdAt)}${account.createdByName ? ` by ${account.createdByName}` : ''}`);

  const note = document.getElementById('manage-note');
  note.hidden = false;
  if (isMe) note.textContent = 'This is your own account. Another administrator would have to deactivate it.';
  else if (account.status === 'invited') note.textContent = 'This person has not set a password yet. Resend gives them a new link (the old one stops working).';
  else if (account.status === 'deactivated') note.textContent = 'This account cannot sign in until it is reactivated.';
  else note.hidden = true;

  const list = document.getElementById('manage-history');
  list.replaceChildren();
  if (!history.length) list.append(el('li', '', 'No history yet.'));
  for (const item of history) {
    const li = el('li');
    li.append(el('span', '', item.summary || item.action));
    const time = el('time', '', formatDateTime(item.createdAt));
    time.dateTime = item.createdAt;
    li.append(time);
    list.append(li);
  }

  const actions = document.getElementById('manage-actions');
  actions.replaceChildren();
  if (account.status === 'invited') {
    actions.append(actionButton('Resend invitation', 'btn-primary', (b) => resendInvite(account, b)));
    if (invitation && invitation.status === 'pending') {
      actions.append(actionButton('Revoke invitation', 'btn-secondary', () => revokeInvite(account)));
    }
  } else if (account.status === 'active' && !isMe) {
    actions.append(actionButton('Deactivate account', 'btn-danger', () => askReason(account, 'deactivate')));
  } else if (account.status === 'deactivated') {
    actions.append(actionButton('Reactivate account', 'btn-primary', () => askReason(account, 'reactivate')));
  }
    if (account.status !== 'invited' && !isMe) {
    actions.append(actionButton('Reset two-factor', 'btn-secondary', () => askReason(account, 'reset-two-factor')));
  }
  const close = actionButton('Close', 'btn-secondary', () => manageDialog.close());
  actions.append(close);
}

async function refreshAfterChange() {
  await Promise.all([openManage(currentAccountId), loadAccounts()]);
}

async function resendInvite(account, button) {
  setBusy(button, true, 'Sending...');
  try {
    const { invitation } = await api.post(`/api/admin/invitations/${account.id}/resend`);
    await showDialog({
      title: 'New link sent.',
      message: invitation.emailDelivered
        ? `${account.name} will receive a new link. The previous link no longer works.`
        : `A new link was printed in the server terminal (email test mode). The previous link no longer works.`,
      confirmText: 'Done',
    });
    await refreshAfterChange();
  } catch (error) {
    setBusy(button, false);
    await showError(error);
  }
}

async function revokeInvite(account) {
  const yes = await showDialog({
    title: 'Revoke this invitation?',
    message: `${account.name}’s link will stop working. You can send a new one later with Resend.`,
    confirmText: 'Revoke invitation',
    cancelText: 'Cancel',
    danger: true,
  });
  if (!yes) return;
  try {
    await api.post(`/api/admin/invitations/${account.id}/revoke`);
    await refreshAfterChange();
  } catch (error) {
    await showError(error);
  }
}

// ---------------- deactivate / reactivate (with a reason) ----------------
const reasonDialog = document.getElementById('reason-dialog');
const reasonForm = document.getElementById('reason-form');
let reasonAction = null; // { account, action }

function askReason(account, action) {
  reasonAction = { account, action };
    const TEXT = {
    deactivate: {
      title: 'Deactivate this account?',
      text: `${account.name} will be signed out at once and will not be able to sign in. Their records are kept.`,
      button: 'Deactivate', style: 'btn-danger',
    },
    reactivate: {
      title: 'Reactivate this account?',
      text: `${account.name} will be able to sign in again with their existing password.`,
      button: 'Reactivate', style: 'btn-primary',
    },
    'reset-two-factor': {
      title: 'Reset two-factor recovery codes?',
      text: `${account.name}’s recovery codes will stop working. Signing in still needs their password and the emailed code; `
        + 'right after their next sign-in they get a new set. They are told by email. '
        + 'Only do this after confirming who is asking.',
      button: 'Reset two-factor', style: 'btn-danger',
    },
  }[action];
  reasonForm.reset();
  clearFieldErrors(reasonForm);
  document.getElementById('reason-title').textContent = TEXT.title;
  document.getElementById('reason-text').textContent = TEXT.text;
  const submit = document.getElementById('reason-submit');
  submit.textContent = TEXT.button;
  submit.className = `btn ${TEXT.style}`;
  openStaticDialog(reasonDialog);
  reasonForm.elements.reason.focus();
}

async function submitReason(event) {
  event.preventDefault();
  clearFieldErrors(reasonForm);
  const reason = reasonForm.elements.reason.value.trim();
  if (reason.length < 5) {
    showFieldErrors(reasonForm, { reason: 'Please give a short reason (at least 5 characters).' }).focus();
    return;
  }
  const { account, action } = reasonAction;
  const button = document.getElementById('reason-submit');
  setBusy(button, true, 'Saving...');
  try {
    await api.post(`/api/admin/users/${account.id}/${action}`, { reason });
    reasonDialog.close();
    await refreshAfterChange();
  } catch (error) {
    await showError(error, reasonForm);
  } finally {
    setBusy(button, false);
  }
}

// ---------------- start ----------------
async function main() {
  const context = await initPortal({ role: 'admin', active: 'users' });
  myUserId = context.user.id;

  setupFilters();
  document.getElementById('invite-button').addEventListener('click', openInvite);
  inviteForm.elements.role.addEventListener('change', syncInviteRole);
  inviteForm.addEventListener('submit', submitInvite);
  reasonForm.addEventListener('submit', submitReason);

  await loadAccounts();
}

main();