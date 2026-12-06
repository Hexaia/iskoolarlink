// frontend/js/core/chosen-classes.js
// The list of classes an irregular student chose (revision 7B), shown the
// same way to the student (enrollment step 3 and 5) and to the registrar
// (application review):
//   renderChosenClasses(container, { classes, totalUnits, limit, problems })

import { groupMeetings } from '/js/student/schedule-format.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

/** "Mon/Wed 8:00–9:30 AM · DIT 201" lines for one class. */
export function scheduleText(meetings) {
  const lines = groupMeetings(meetings || []).map((g) => `${g.days} ${g.time} · ${g.room}`);
  return lines.length ? lines.join('\n') : 'No meeting times yet';
}

/** "18 units" or "18 of 24 units". */
export function unitsText(total, limit) {
  return limit ? `${total} of ${limit} units` : `${total} unit${total === 1 ? '' : 's'}`;
}

export function renderChosenClasses(container, choices, { emptyText = 'No classes chosen yet.' } = {}) {
  container.replaceChildren();
  const { classes = [], totalUnits = 0, limit = null, problems = [] } = choices || {};

  if (problems.length) {
    const box = el('div', 'alert alert-error chosen-problems');
    const ul = el('ul');
    problems.forEach((p) => ul.append(el('li', '', p)));
    box.append(ul);
    container.append(box);
  }
  if (!classes.length) {
    container.append(el('p', 'dash-muted', emptyText));
    return;
  }

  const wrap = el('div', 'table-wrap');
  const table = el('table', 'data-table chosen-table');
  const head = el('tr');
  ['Subject', 'Units', 'Section', 'Schedule', 'Instructor'].forEach((h) => {
    const th = el('th', '', h);
    th.scope = 'col';
    head.append(th);
  });
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  for (const c of classes) {
    const tr = el('tr');
    const subject = el('td');
    subject.append(el('strong', '', c.code), el('span', 'chosen-title', c.title));
    tr.append(
      subject,
      el('td', '', c.units),
      el('td', '', c.sectionName),
      el('td', 'chosen-schedule', scheduleText(c.meetings)),
      el('td', '', c.instructor || '—'),
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  container.append(wrap, el('p', 'chosen-total', `Total: ${classes.length} class${classes.length === 1 ? '' : 'es'} · ${unitsText(totalUnits, limit)}`));
}