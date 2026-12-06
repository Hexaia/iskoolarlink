// frontend/js/student/academic.js
// Academic information (S05): program and term, enrollment status, the
// section and class schedule once enrolled, and the registrar's contact.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';
import { groupMeetings } from '/js/student/schedule-format.js';

const STATUS = {
  enrolled: 'Enrolled',
  approved: 'Approved',
  under_review: 'Under Review',
  pending: 'Pending',
  for_compliance: 'For Compliance',
  rejected: 'Not approved',
  not_submitted: 'Not submitted',
  not_applied: 'Not yet applied',
  dropped: 'Dropped',
  withdrawn: 'Withdrawn',
};
const YEAR = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year', 5: '5th year', 6: '6th year' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);

function renderProgram(data) {
  const { program, term, status } = data;
  $('dept-code').textContent = program.departmentCode || '';
  $('program-name').textContent = program.programName || 'Program not chosen yet';
  $('dept-name').textContent = program.departmentName || 'Choose your program in your enrollment application.';
  const [year, semester] = term ? term.label.replace('AY ', '').split(' · ') : ['—', '—'];
  $('fact-year').textContent = year;
  $('fact-semester').textContent = semester;
  $('fact-level').textContent = YEAR[program.yearLevel] || '—';
  const badge = $('fact-status');
  badge.textContent = STATUS[status] || status;
  badge.dataset.status = status;
}

function renderClasses(data) {
  const { enrollment, classes, status } = data;
  const seated = enrollment && enrollment.sectionName;
  $('classes-table-wrap').hidden = !seated;
  $('track-link').hidden = Boolean(seated);

  if (seated) {
    $('classes-title').textContent = enrollment.isIrregular ? 'Your chosen classes' : `Section ${enrollment.sectionName}`;
    $('classes-text').textContent = classes.length
      ? 'Your registered subjects and meeting times for this term.'
      : 'No subjects have been added to your section yet. Check back soon.';
    $('classes-meta').textContent = `Enrollment reference: ${enrollment.referenceNo}`;
    const body = $('classes');
    body.replaceChildren();
    for (const c of classes) {
      const groups = groupMeetings(c.meetings);
      const when = el('td');
      const room = el('td');
      if (groups.length === 0) {
        when.append(el('span', 'acad-tba', 'To be announced'));
        room.append(el('span', 'acad-tba', '—'));
      }
      for (const g of groups) {
        when.append(el('span', 'acad-when', `${g.days} ${g.time}`));
        room.append(el('span', 'acad-when', g.room));
      }
      const tr = el('tr');
      tr.append(el('td', '', c.code), el('td', '', c.title), el('td', '', String(c.units)), when, room);
      body.append(tr);
    }
    $('total-units').textContent = String(data.totalUnits);
    return;
  }

  // Not seated yet: say why, like the design's "coming soon" card.
  $('classes-title').textContent = 'Your class schedule is coming soon.';
  $('classes-text').textContent = status === 'approved'
    ? 'Your enrollment is approved. Your class information will appear here once the registrar assigns your section.'
    : 'Once your enrollment is approved and you are assigned to a section, your official class information will appear here.';
  $('classes-meta').textContent = status === 'approved'
    ? 'SECTION: Being assigned · SCHEDULE: Follows your section'
    : 'SECTION: Not yet assigned · SCHEDULE: Awaiting enrollment approval';
}

async function main() {
  await initPortal({ role: 'student', active: 'academic' });
  try {
    const data = await api.get('/api/student/academic');
    renderProgram(data);
    renderClasses(data);
    const r = data.registrar;
    $('registrar-contact').textContent = [r.email, r.hours].filter(Boolean).join(' · ');
  } catch (error) {
    $('program-name').textContent = 'Your academic information could not load';
    await showDialog({ title: 'Academic information could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();