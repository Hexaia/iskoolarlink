// frontend/js/admin/dashboard.js
// Administrator dashboard (A01): fills the cards with real numbers
// from GET /api/admin/dashboard.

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

const formatNumber = (n) => new Intl.NumberFormat('en-PH').format(n);
const twoDigits = (n) => String(n).padStart(2, '0'); // "04 Departments", like the design
const formatDate = (iso) =>
  new Date(iso).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' });

function timeAgo(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return formatDate(iso);
}

function cell(text) {
  const td = document.createElement('td');
  td.textContent = text ?? '—';
  return td;
}

function renderStats(stats) {
  const small = ['rejected', 'applicants', 'departments', 'programs'];
  document.querySelectorAll('[data-stat]').forEach((node) => {
    const value = stats[node.dataset.stat] ?? 0;
    node.textContent = small.includes(node.dataset.stat) ? twoDigits(value) : formatNumber(value);
  });
}

function renderApplications(rows) {
  const body = document.getElementById('recent-applications');
  body.replaceChildren();
  document.getElementById('recent-empty').hidden = rows.length > 0;
  for (const row of rows) {
    const tr = document.createElement('tr');
    const [label, cls] = STATUS[row.status] || [row.status, 'badge-neutral'];
    const statusCell = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `badge ${cls}`;
    badge.textContent = label;
    statusCell.append(badge);
    tr.append(
      cell(row.studentNumber),
      cell(row.studentName),
      cell(row.departmentCode),
      cell(row.submittedAt ? formatDate(row.submittedAt) : '—'),
      statusCell
    );
    body.append(tr);
  }
}

function renderActivities(rows) {
  const list = document.getElementById('activities');
  list.replaceChildren();
  document.getElementById('activities-empty').hidden = rows.length > 0;
  for (const row of rows) {
    const item = document.createElement('p');
    item.className = 'activity-item';
    const text = document.createElement('span');
    text.textContent = row.summary;
    const time = document.createElement('time');
    time.dateTime = row.createdAt;
    time.textContent = timeAgo(row.createdAt);
    item.append(text, time);
    list.append(item);
  }
}

function renderDepartments(rows) {
  const list = document.getElementById('departments');
  list.replaceChildren();
  const max = Math.max(...rows.map((r) => r.students), 0);
  for (const row of rows) {
    const wrap = document.createElement('div');
    const head = document.createElement('p');
    head.className = 'dept-row-head';
    const code = document.createElement('strong');
    code.textContent = row.code;
    code.title = row.name;
    const count = document.createElement('span');
    count.textContent = `${formatNumber(row.students)} student${row.students === 1 ? '' : 's'}`;
    head.append(code, count);

    const bar = document.createElement('div');
    bar.className = `dept-bar${max > 0 && row.students === max ? ' is-top' : ''}`;
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `${row.name}: ${row.students} students`);
    const fill = document.createElement('span');
    fill.style.width = max > 0 ? `${Math.round((row.students / max) * 100)}%` : '0%';
    bar.append(fill);

    wrap.append(head, bar);
    list.append(wrap);
  }
}

async function main() {
  await initPortal({ role: 'admin', active: 'dashboard' });

  document.getElementById('today').textContent = new Date().toLocaleDateString('en-PH', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila',
  });

  try {
    const data = await api.get('/api/admin/dashboard');
    document.getElementById('term-label').textContent = data.term ? data.term.label : 'No current term set';
    renderStats(data.stats);
    renderApplications(data.recentApplications);
    renderActivities(data.recentActivities);
    renderDepartments(data.departmentDistribution);
  } catch (error) {
    await showDialog({ title: 'The dashboard could not load.', message: error.message });
  }
}

main();