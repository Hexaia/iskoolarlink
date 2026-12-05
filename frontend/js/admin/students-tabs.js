// frontend/js/admin/students-tabs.js
// The tab bar shared by every page of the "Students" area (revision 6):
//   Student list · Sign-up requests · Official records
// The Sign-up requests tab shows how many requests are waiting.
// To add a tab (e.g. Walk-in), add one line to TABS: nothing else changes.
//
//   import { renderStudentTabs } from '/js/admin/students-tabs.js';
//   renderStudentTabs('list');   // in the page: <nav class="page-tabs" id="students-tabs"></nav>

import { api } from '/js/core/api.js';

const TABS = [
  { key: 'list', label: 'Student list', href: '/pages/admin/students.html' },
  { key: 'signups', label: 'Sign-up requests', href: '/pages/admin/signups.html', badge: 'signups' },
  { key: 'records', label: 'Official records', href: '/pages/admin/records.html' },
];

/** Draws the tabs into #students-tabs and marks the current one. */
export async function renderStudentTabs(current) {
  const nav = document.getElementById('students-tabs');
  if (!nav) return;
  nav.setAttribute('aria-label', 'Students');
  nav.replaceChildren();
  const badges = {};
  for (const tab of TABS) {
    const link = document.createElement('a');
    link.href = tab.href;
    link.textContent = tab.label;
    if (tab.key === current) link.setAttribute('aria-current', 'page');
    if (tab.badge) {
      const badge = document.createElement('span');
      badge.className = 'tab-badge';
      badge.hidden = true;
      link.append(badge);
      badges[tab.badge] = { link, badge, label: tab.label };
    }
    nav.append(link);
  }

  // Waiting sign-up requests (the list already returns the counts).
  if (badges.signups) {
    try {
      const { counts } = await api.get('/api/admin/signups?view=open');
      const n = counts ? counts.open : 0;
      const { link, badge, label } = badges.signups;
      badge.textContent = String(n);
      badge.hidden = n === 0;
      link.setAttribute('aria-label', n ? `${label}, ${n} waiting` : label);
    } catch {
      // The badge is optional; the tab still works.
    }
  }
}