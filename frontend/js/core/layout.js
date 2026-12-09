// frontend/js/core/layout.js
// Builds the portal shell around every signed-in page and guards it.
//
//   import { initPortal } from '/js/core/layout.js';
//   const context = await initPortal({ role: 'admin', active: 'dashboard' });
//
// What it does:
//   1. Asks the server who is signed in (GET /api/portal/context).
//      - Nobody signed in  -> back to the sign-in page
//      - Wrong role        -> to that person's own dashboard
//   2. Draws the sidebar, top bar, mobile bar and mobile menu.
//   3. Wires the notification bell, Logout and the help link.
//   4. Returns the context (user, term, campus) for the page to use.

import { api } from '/js/core/api.js';
import { openStaticDialog } from '/js/core/dialog.js';
import '/js/core/fields.js'; // smart fields: phones, student numbers, emails, names, codes
import { renderStudentTabs } from '/js/admin/students-tabs.js';

const HOME = { admin: '/pages/admin/dashboard.html', student: '/pages/student/dashboard.html' };

// Menu entries, in the order of the design. `href: null` = module not
// built yet: shown greyed out with a "Soon" tag instead of a dead link.
const MENUS = {
    // The student menu is grouped under small headings too (revision 7).
  student: {
    portalName: 'Student portal',
    groups: [
      { label: 'Overview', items: [
        { key: 'dashboard', label: 'Dashboard', icon: 'grid', href: HOME.student },
      ] },
      { label: 'Enrollment', items: [
        { key: 'enrollment', label: 'Enrollment', icon: 'file', href: '/pages/student/enrollment.html' },
        { key: 'documents', label: 'My Documents', icon: 'clipboard', href: '/pages/student/documents.html' },
        { key: 'registration', label: 'Registration Form', icon: 'clipboard', href: '/pages/student/registration.html' },
      ] },
      { label: 'Academics', items: [
        { key: 'academic', label: 'Academic Information', icon: 'building', href: '/pages/student/academic.html' },
        { key: 'grades', label: 'Grades', icon: 'award', href: '/pages/student/grades.html' },
      ] },
      { label: 'Account', items: [
        { key: 'profile', label: 'My Profile', icon: 'user', href: '/pages/student/profile.html' },
        { key: 'settings', label: 'Settings', icon: 'sliders', href: '/pages/student/settings.html' },
      ] },
    ],
  },
    // The administrator menu is grouped under small headings (revision 6).
  admin: {
    portalName: 'Administrator portal',
    groups: [
      { label: 'Overview', items: [
        { key: 'dashboard', label: 'Dashboard', icon: 'grid', href: HOME.admin },
      ] },
      { label: 'Students', items: [
        // Student list, Sign-up requests and Official records are tabs inside.
        { key: 'students', label: 'Students', icon: 'users', href: '/pages/admin/students.html' },
      ] },
      { label: 'Enrollment', items: [
        { key: 'applications', label: 'Enrollment Management', icon: 'file', href: '/pages/admin/applications.html' },
        { key: 'documents', label: 'Document Verification', icon: 'clipboard', href: '/pages/admin/documents.html' },
      ] },
      { label: 'Academics', items: [
        { key: 'sections', label: 'Classes and Sections', icon: 'calendar', href: '/pages/admin/sections.html' },
        { key: 'grades', label: 'Grade Management', icon: 'award', href: '/pages/admin/grades.html' },
        { key: 'departments', label: 'Departments and Programs', icon: 'building', href: '/pages/admin/departments.html' },
      ] },
      { label: 'System', items: [
        { key: 'reports', label: 'Reports', icon: 'chart', href: '/pages/admin/reports.html' },
        { key: 'activity', label: 'Activity log', icon: 'history', href: '/pages/admin/activity.html' },
        { key: 'users', label: 'User Management', icon: 'userCog', href: '/pages/admin/users.html' },
        { key: 'settings', label: 'Settings', icon: 'sliders', href: '/pages/admin/settings.html' },
      ] },
    ],
  },
};

/** The menu as groups: { label, items }. The student menu is one group. */
const groupsOf = (menu) => menu.groups || [{ label: menu.sectionLabel, items: menu.items }];

// Simple line icons (fixed text written by us, never user input).
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.3c2.1.7 3.5 2.6 3.5 5.7"/>',
  userCog: '<circle cx="10" cy="8" r="4"/><path d="M3 21c0-4 3.1-7 7-7 1.2 0 2.3.3 3.3.8"/><circle cx="18" cy="17" r="2.5"/><path d="M18 13v1.5M18 19.5V21M14 17h1.5M20.5 17H22"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 12l2 2 4-4"/>',
  building: '<path d="M3 21h18M5 21V10M19 21V10M9 21v-6h6v6M2 10l10-6 10 6"/>',
  award: '<path d="M3 21h18M5 21V10M19 21V10M12 4l9 5H3z"/><path d="M9 14h6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-5M12 16V8M16 16v-3"/>',
  userPlus: '<circle cx="10" cy="8" r="4"/><path d="M3 21c0-4 3.1-7 7-7s7 3 7 7"/><path d="M19 8v6M16 11h6"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>',
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 16l4-4-4-4M19 12H9"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 6 2 7 2 7H4s2-1 2-7"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** Creates an element with a class and (safe) text. */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function brandMark() {
  const mark = el('span', 'portal-brand-mark');
  const img = el('img');
  img.src = '/assets/images/logo-mark.svg';
  img.alt = '';
  mark.append(img);
  return mark;
}

/** One menu entry: a link, or a disabled "Soon" entry. */
function navItem(item, active) {
  if (!item.href) {
    const soon = el('span', 'portal-nav-item is-soon');
    soon.setAttribute('aria-disabled', 'true');
    soon.title = 'Available in a later phase';
    soon.innerHTML = icon(item.icon);
    soon.append(el('span', '', item.label), el('span', 'soon-tag', 'Soon'));
    return soon;
  }
  const link = el('a', 'portal-nav-item');
  link.href = item.href;
  if (item.key === active) link.setAttribute('aria-current', 'page');
  link.innerHTML = icon(item.icon);
  link.append(el('span', '', item.label));
  return link;
}

function buildSidebar(menu, active, context) {
  const sidebar = document.getElementById('portal-sidebar');
  sidebar.replaceChildren();

  const brand = el('div', 'portal-brand');
  const names = el('div');
  names.append(el('p', 'portal-brand-name', 'CvSU'), el('p', 'portal-brand-campus', context.campus.campus));
  brand.append(brandMark(), names);

    // One small heading and one list per group; Logout goes in the last list.
  const parts = [];
  const groups = groupsOf(menu);
  let nav;
  groups.forEach((group, i) => {
    parts.push(el('p', `portal-nav-label${i > 0 ? ' is-group' : ''}`, group.label));
    nav = el('nav', 'portal-nav');
    nav.setAttribute('aria-label', groups.length > 1 ? `${group.label} menu` : 'Main menu');
    group.items.forEach((item) => nav.append(navItem(item, active)));
    parts.push(nav);
  });

  const logout = el('button', 'portal-nav-item');
  logout.type = 'button';
  logout.dataset.action = 'logout';
  logout.innerHTML = icon('logout');
  logout.append(el('span', '', 'Logout'));
  nav.append(logout);

  const help = el('div', 'portal-help');
  const helpLink = el('a', '', 'Contact the registrar ↗');
  helpLink.href = `mailto:${context.campus.registrarEmail}`;
  help.append(el('p', 'portal-help-title', 'Need a little help?'), helpLink);

  sidebar.append(brand, el('p', 'portal-brand-label', 'University portal'), ...parts, help);
}

function bellButton(count) {
  const bell = el('button', 'portal-bell');
  bell.type = 'button';
  bell.dataset.action = 'notifications';
  bell.setAttribute('aria-haspopup', 'dialog');
  bell.setAttribute('aria-expanded', 'false');
  updateBell(bell, count);
  return bell;
}

function updateBell(bell, count) {
  // Always a bell icon; a small red badge shows the unread count (9+ above 9).
  bell.innerHTML = icon('bell');
  if (count > 0) bell.append(el('span', 'portal-bell-badge', count > 9 ? '9+' : String(count)));
  bell.setAttribute('aria-label', count > 0 ? `Notifications, ${count} unread` : 'Notifications, none unread');
}

function displayName(user) {
  return user.role === 'admin' && user.positionTitle ? `${user.displayName} · ${user.positionTitle}` : user.displayName;
}

function buildTopbar(menu, context) {
  const bar = document.getElementById('portal-topbar');
  bar.replaceChildren();
  const info = el('div', 'portal-topbar-info');
  info.append(
    el('span', '', context.term ? context.term.label.replace(' · ', ' / ') : 'No current term'),
    el('span', 'divider'),
    el('span', '', displayName(context.user)),
    bellButton(context.unreadNotifications)
  );
  bar.append(el('p', 'portal-topbar-title', menu.portalName), info);
}

function buildMobile(menu, active, context) {
  // Green bar with brand, bell and menu button.
  const bar = document.getElementById('portal-mobilebar');
  bar.replaceChildren();
  const name = el('p', 'portal-mobilebar-name', context.campus.university);
  name.append(el('span', '', context.campus.campus));
  const actions = el('div', 'portal-mobilebar-actions');
  const menuButton = el('button', 'portal-menu-button');
  menuButton.type = 'button';
  menuButton.setAttribute('aria-label', 'Open menu');
  menuButton.innerHTML = icon('menu');
  actions.append(bellButton(context.unreadNotifications), menuButton);
  bar.append(brandMark(), name, actions);

  // Full-screen menu (a <dialog>, so Esc and focus work automatically).
  const dialog = el('dialog', 'portal-menu');
  dialog.setAttribute('aria-label', 'Menu');
  const panel = el('div', 'portal-menu-panel');
  const head = el('div', 'portal-menu-head');
  const close = el('button', 'dialog-close', '×');
  close.type = 'button';
  close.dataset.dialogClose = '';
  close.setAttribute('aria-label', 'Close menu');
  head.append(el('p', 'portal-menu-title', `CvSU / ${context.campus.campus}`), close);
  const nav = el('nav', 'portal-menu-nav');
  const groups = groupsOf(menu);
  for (const item of groups.flatMap((g) => g.items.map((it, i) => ({ ...it, heading: groups.length > 1 && i === 0 ? g.label : null })))) {
    if (item.heading) nav.append(el('p', 'portal-menu-group', item.heading));
    if (item.href) {
      const link = el('a', 'btn btn-secondary', item.label);
      link.href = item.href;
      if (item.key === active) link.setAttribute('aria-current', 'page');
      nav.append(link);
    } else {
      const soon = el('span', 'btn btn-secondary is-soon', item.label);
      soon.setAttribute('aria-disabled', 'true');
      soon.append(el('span', 'soon-tag', 'Soon'));
      nav.append(soon);
    }
  }
  const logout = el('button', 'btn btn-secondary', 'Logout');
  logout.type = 'button';
  logout.dataset.action = 'logout';
  nav.append(logout);
  panel.append(head, el('p', 'portal-menu-user', `Signed in as ${displayName(context.user)}`), nav);
  dialog.append(panel);
  document.body.append(dialog);

  menuButton.addEventListener('click', () => openStaticDialog(dialog));
}

// ---------------- Notifications ----------------
function timeAgo(isoDate) {
  const minutes = Math.round((Date.now() - new Date(isoDate).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return new Date(isoDate).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}

// The panel drops down under the bell (a full-width sheet on phones).
let openPanel = null; // { panel, bell, onKey, onClick }

function closeNotifications({ returnFocus = true } = {}) {
  if (!openPanel) return;
  const { panel, bell, onKey, onClick } = openPanel;
  openPanel = null;
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onClick, true);
  window.removeEventListener('resize', closeNotifications);
  panel.remove();
  bell.setAttribute('aria-expanded', 'false');
  if (returnFocus) bell.focus();
}

function placePanel(panel, bell) {
  const bar = bell.closest('header');
  const phone = window.matchMedia('(max-width: 900px)').matches;
  const top = (bar ? bar.getBoundingClientRect().bottom : bell.getBoundingClientRect().bottom) + (phone ? 0 : 8);
  const right = Math.max(window.innerWidth - bell.getBoundingClientRect().right - 8, 16);
  panel.style.top = `${top}px`;
  panel.style.right = `${right}px`;
}

async function toggleNotifications(bell) {
  if (openPanel) {
    const sameBell = openPanel.bell === bell;
    closeNotifications({ returnFocus: sameBell });
    if (sameBell) return;
  }

  const panel = el('div', 'notif-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'notifications-title');
  panel.tabIndex = -1;
  const header = el('div', 'notif-panel-head');
  const title = el('h2', 'notif-panel-title', 'Notifications');
  title.id = 'notifications-title';
  const close = el('button', 'dialog-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close notifications');
  close.addEventListener('click', () => closeNotifications());
  header.append(title, close);

  const list = el('div', 'notification-list');
  list.append(el('p', 'notification-empty', 'Loading…'));
  panel.append(header, list);
  document.body.append(panel);
  placePanel(panel, bell);
  bell.setAttribute('aria-expanded', 'true');

  const onKey = (event) => {
    if (event.key === 'Escape') closeNotifications();
  };
  const onClick = (event) => {
    if (!panel.contains(event.target) && !event.target.closest('.portal-bell')) closeNotifications({ returnFocus: false });
  };
  openPanel = { panel, bell, onKey, onClick };
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onClick, true);
  window.addEventListener('resize', closeNotifications);
  panel.focus();

  try {
    const { notifications } = await api.get('/api/portal/notifications');
    if (!panel.isConnected) return; // closed while loading
    list.replaceChildren();
    if (!notifications.length) {
      list.append(el('p', 'notification-empty', 'You have no notifications yet.'));
    }
    for (const n of notifications) {
      const item = el('div', `notification-item${n.isRead ? ' is-read' : ''}`);
      item.append(el('p', 'notification-item-title', n.title));
      if (n.body) item.append(el('p', 'notification-item-body', n.body));
      item.append(el('p', 'notification-item-time', timeAgo(n.createdAt)));
      list.append(item);
    }
    if (notifications.some((n) => !n.isRead)) {
      await api.patch('/api/portal/notifications/read-all');
      document.querySelectorAll('.portal-bell').forEach((b) => updateBell(b, 0));
    }
  } catch (error) {
    list.replaceChildren(el('p', 'notification-empty', error.message));
  }
}

// ---------------- Logout ----------------
async function logout() {
  try {
    await api.post('/api/auth/logout');
  } finally {
    window.location.assign('/pages/auth/sign-in.html?signedout=1');
  }
}

/**
 * Sends the visitor to the right place if they may not see this page.
 * Returns the context when they may.
 */
async function guard(role) {
  let context;
  try {
    context = await api.get('/api/portal/context');
  } catch (error) {
    if (error.status === 401) {
      window.location.replace('/pages/auth/sign-in.html?expired=1');
      return null;
    }
    throw error;
  }
  if (context.user.role !== role) {
    window.location.replace(HOME[context.user.role]);
    return null;
  }
  return context;
}

export async function initPortal({ role, active }) {
  const context = await guard(role);
  if (!context) return new Promise(() => {}); // leaving the page; stop here

  const menu = MENUS[role];
  buildSidebar(menu, active, context);
  buildTopbar(menu, context);
  buildMobile(menu, active, context);

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'logout') logout();
    if (target.dataset.action === 'notifications') toggleNotifications(target);
  });

  document.body.classList.remove('is-loading');
  return context;
}
