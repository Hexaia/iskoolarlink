// frontend/js/student/registration.js
// Registration form (S09 / S09R): "not available yet" until the student is
// enrolled and seated; then an on-screen copy and "Download PDF".

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const YEAR = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
const $ = (id) => document.getElementById(id);

function render(data) {
  const { student: s, program: p, term } = data;
  const name = [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ');
  const [year, semester] = term ? term.label.replace('AY ', '').split(' · ') : ['', ''];
  $('reg-name').textContent = name;
  $('reg-line').textContent = [s.studentNumber, p.departmentCode, p.programName].filter(Boolean).join(' · ');
  $('reg-term').textContent = term ? [`AY ${year}`, semester, YEAR[p.yearLevel]].filter(Boolean).join(' · ') : '';

  $('reg-wait').hidden = data.available;
  $('reg-ready').hidden = !data.available;
  if (!data.available) return;

  $('page-title').textContent = 'Registration form · Available';
  $('crumb').textContent = 'Registration form · Available';
  $('ready-meta').textContent = `PDF · AY ${year} · ${semester} · Issued by the registrar`;
  $('paper-university').textContent = [data.campus.university, data.campus.campus].filter(Boolean).join(' · ');
  $('paper-office').textContent = data.campus.office;
  $('paper-who').textContent = `${name}  ·  ${s.studentNumber}  ·  ${data.enrollment.isIrregular ? 'Irregular' : `Section ${data.enrollment.sectionName}`}`;
  $('paper-program').textContent = `${p.programName} · ${p.departmentCode} · AY ${year} / ${semester} · Reference ${data.enrollment.referenceNo}`;

  const body = $('paper-rows');
  body.replaceChildren();
  for (const c of data.classes) {
    // The server already grouped the times; reuse the same layout as Academic information.
    const when = el('td');
    const room = el('td');
    if (!c.schedule.length) {
      when.textContent = 'To be announced';
      room.textContent = '—';
    }
    for (const line of c.schedule) {
      when.append(el('span', 'reg-when', line.when));
      room.append(el('span', 'reg-when', line.room));
    }
    const tr = el('tr');
    tr.append(el('td', '', c.code), el('td', '', c.title), el('td', '', String(c.units)), when, room);
    body.append(tr);
  }
  const count = data.classes.length;
  $('paper-total').textContent = `${count} subject${count === 1 ? '' : 's'} · ${data.totalUnits} total units`;
  $('paper-issued').textContent = `Issued electronically by the ${data.campus.office}. Retain a copy for your records.`;
}

async function main() {
  await initPortal({ role: 'student', active: 'registration' });
  try {
    render(await api.get('/api/student/registration'));
  } catch (error) {
    $('reg-name').textContent = 'Your registration form could not load';
    await showDialog({ title: 'Your registration form could not load.', message: error.message, confirmText: 'Close' });
  }
}

main();