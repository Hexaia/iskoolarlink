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
    text.textContent = row.actorName ? `${row.summary} · ${row.actorName}` : row.summary;
    const time = document.createElement('time');
    time.dateTime = row.createdAt;
    time.textContent = timeAgo(row.createdAt);
    item.append(text, time);
    list.append(item);
  }
}

// ---------- Department distribution: donut chart + legend ----------
// One color per department, always in the same order (departments come
// sorted by code), so a department keeps its color. Checked for
// color-blind readability; the legend always shows the numbers too.
const DEPT_COLORS = ['#24875a', '#dba21f', '#3370c4', '#d0532f', '#7a5bc4', '#2a9d9a'];
const OTHER_COLOR = '#9aa59f'; // any 7th+ department
const SVG_NS = 'http://www.w3.org/2000/svg';
const RADIUS = 15.9155; // circumference = 100, so dash lengths are percentages

function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

const studentsText = (n) => `${formatNumber(n)} student${n === 1 ? '' : 's'}`;
const percentText = (part, total) => (total > 0 ? `${Math.round((part / total) * 100)}%` : '0%');

function renderDepartments(rows) {
  const box = document.getElementById('departments');
  box.replaceChildren();
  const total = rows.reduce((sum, r) => sum + r.students, 0);
  const colored = rows.map((row, i) => ({ ...row, color: DEPT_COLORS[i] || OTHER_COLOR }));

  // The donut
  const figure = document.createElement('div');
  figure.className = 'donut';
  const chart = svg('svg', { viewBox: '0 0 42 42', class: 'donut-svg' });
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', total > 0
    ? `Students per department: ${colored.map((r) => `${r.code} ${r.students} (${percentText(r.students, total)})`).join(', ')}`
    : 'No students yet');
  chart.append(svg('circle', { cx: 21, cy: 21, r: RADIUS, class: 'donut-track' }));

  const center = document.createElement('div');
  center.className = 'donut-center';
  const bigText = document.createElement('strong');
  const smallText = document.createElement('span');
  center.append(bigText, smallText);
  const showTotal = () => {
    bigText.textContent = formatNumber(total);
    smallText.textContent = total === 1 ? 'student' : 'students';
  };
  const showDepartment = (row) => {
    bigText.textContent = percentText(row.students, total);
    smallText.textContent = `${row.code} · ${studentsText(row.students)}`;
  };
  showTotal();

  const legend = document.createElement('ul');
  legend.className = 'donut-legend';
  const highlight = (code) => {
    figure.classList.toggle('is-hovering', Boolean(code));
    box.querySelectorAll('[data-dept]').forEach((n) => n.classList.toggle('is-active', n.dataset.dept === code));
  };

  const gap = colored.filter((r) => r.students > 0).length > 1 ? 0.8 : 0; // small white gap between slices
  let start = 0;
  for (const row of colored) {
    const share = total > 0 ? (row.students / total) * 100 : 0;
    if (share > 0) {
      const length = Math.max(share - gap, 0.4);
      const slice = svg('circle', {
        cx: 21, cy: 21, r: RADIUS,
        class: 'donut-slice',
        stroke: row.color,
        'stroke-dasharray': `${length} ${100 - length}`,
        'stroke-dashoffset': String(25 - start), // start at 12 o'clock, go clockwise
        tabindex: '0',
        'data-dept': row.code,
      });
      slice.setAttribute('aria-label', `${row.name}: ${studentsText(row.students)}, ${percentText(row.students, total)}`);
      const tip = svg('title', {});
      tip.textContent = `${row.name}: ${studentsText(row.students)} (${percentText(row.students, total)})`;
      slice.append(tip);
      const enter = () => { showDepartment(row); highlight(row.code); };
      const leave = () => { showTotal(); highlight(null); };
      slice.addEventListener('mouseenter', enter);
      slice.addEventListener('focus', enter);
      slice.addEventListener('mouseleave', leave);
      slice.addEventListener('blur', leave);
      chart.append(slice);
      start += share;
    }

    const item = document.createElement('li');
    item.dataset.dept = row.code;
    item.title = row.name;
    const dot = document.createElement('span');
    dot.className = 'donut-dot';
    dot.style.background = row.color;
    const code = document.createElement('strong');
    code.textContent = row.code;
    const count = document.createElement('span');
    count.className = 'donut-count';
    count.textContent = studentsText(row.students);
    const pct = document.createElement('span');
    pct.className = 'donut-pct';
    pct.textContent = percentText(row.students, total);
    item.append(dot, code, count, pct);
    item.addEventListener('mouseenter', () => { if (row.students > 0) { showDepartment(row); highlight(row.code); } });
    item.addEventListener('mouseleave', () => { showTotal(); highlight(null); });
    legend.append(item);
  }

  figure.append(chart, center);
  box.append(figure, legend);
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'dash-empty';
    empty.textContent = 'No departments yet.';
    box.append(empty);
  } else if (total === 0) {
    smallText.textContent = 'No students yet';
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