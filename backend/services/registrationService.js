// backend/services/registrationService.js
// The student's official Registration Form (S09 / S09R).
// It is available only when the student is ENROLLED for the current term
// and seated in a section. The PDF is built on the server with pdf-lib
// (no browser tricks), from the same data as Academic information.
//
// Revision 4: the PDF follows the CvSU Registration Form layout:
//   page 1  header with the institution logo, student information,
//           one row per subject (lecture and laboratory of the same
//           subject are ONE row: UNITS · LEC · LAB · HOUR), totals,
//           the validation box and the student's signature line
//   page 2  the weekly class schedule grid (each meeting is a block with
//           the course code, Lec or Lab, the room and the instructor
//           when one was entered)
// The logo is read from frontend/assets/images/logo-cor.png (PNG or JPG).
// If the file is missing, the header shows the names only.

const fs = require('fs/promises');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const { getSettings } = require('./settingsService');
const { getMyAcademic } = require('./academicService');
const { splitUnits, contactHours } = require('./catalogService');

const LOGO_FILE = path.join(__dirname, '..', '..', 'frontend', 'assets', 'images', 'logo-cor.png');
const SHORT_DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG_DAYS = ['', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };

/** "08:00","09:30" -> "8:00–9:30 AM" (same format as the web page). */
function timeRange(start, end) {
  const clock = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return { text: `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}`, half: h < 12 ? 'AM' : 'PM' };
  };
  const a = clock(start);
  const b = clock(end);
  return a.half === b.half ? `${a.text}–${b.text} ${b.half}` : `${a.text} ${a.half}–${b.text} ${b.half}`;
}

/** Joins meetings with the same time and room: "Mon/Wed 8:00–9:30 AM". */
function scheduleLines(meetings) {
  const groups = [];
  for (const m of meetings) {
    const found = groups.find((g) => g.start === m.start && g.end === m.end && g.room === m.roomCode);
    if (found) found.days.push(m.day);
    else groups.push({ start: m.start, end: m.end, room: m.roomCode, days: [m.day] });
  }
  return groups.map((g) => ({
    when: `${g.days.sort((x, y) => x - y).map((d) => SHORT_DAYS[d]).join('/')} ${timeRange(g.start, g.end)}`,
    room: g.room,
  }));
}

/** Everything the Registration form page shows. */
async function getMyRegistration(user) {
  const academic = await getMyAcademic(user);
  const campus = await getSettings(['campus_university_name', 'campus_name']);
  const e = academic.enrollment;
  const available = Boolean(e && e.status === 'enrolled' && e.sectionName);
  return {
    available,
    student: academic.student,
    program: academic.program,
    term: academic.term,
    status: academic.status,
    enrollment: e,
    campus: {
      university: campus.campus_university_name || 'Cavite State University',
      campus: campus.campus_name || '',
      office: academic.registrar.office,
    },
    classes: available
      ? academic.classes.map((c) => ({ code: c.code, title: c.title, units: c.units, schedule: scheduleLines(c.meetings) }))
      : [],
    totalUnits: available ? academic.totalUnits : 0,
  };
}

/** The extra details only the PDF needs (lecture/lab, meeting types, validation). */
async function formDetails(user, termId) {
  const [[enrollment]] = await pool.query(
    `SELECT se.id, se.section_assigned_at AS validatedAt, u.display_name AS validatedBy
       FROM student_enrollments se
       LEFT JOIN users u ON u.id = se.section_assigned_by
      WHERE se.student_id = ? AND se.term_id = ?`,
    [user.studentId, termId]
  );
  const [[student]] = await pool.query('SELECT home_address AS address FROM students WHERE id = ?', [user.studentId]);
  const [classes] = await pool.query(
    `SELECT c.id, c.instructor_name AS instructor, sub.code, sub.title, sub.units, sub.lec_units, sub.lab_units
       FROM enrollment_subjects es
       JOIN classes c ON c.id = es.class_id
       JOIN subjects sub ON sub.id = c.subject_id
      WHERE es.enrollment_id = ? AND es.status = 'registered'
      ORDER BY sub.code`,
    [enrollment.id]
  );
  const [meetings] = await pool.query(
    `SELECT cs.class_id AS classId, cs.day_of_week AS day, cs.meeting_type AS type,
            TIME_FORMAT(cs.start_time, '%H:%i') AS start, TIME_FORMAT(cs.end_time, '%H:%i') AS end,
            r.code AS roomCode
       FROM class_schedules cs
       JOIN rooms r ON r.id = cs.room_id
       JOIN enrollment_subjects es ON es.class_id = cs.class_id
      WHERE es.enrollment_id = ? AND es.status = 'registered'
      ORDER BY cs.day_of_week, cs.start_time`,
    [enrollment.id]
  );
  const perUnit = await contactHours();
  return {
    address: (student && student.address) || '',
    validatedBy: enrollment.validatedBy || '',
    validatedAt: enrollment.validatedAt,
    rows: classes.map((c) => {
      const { lecUnits, labUnits } = splitUnits(c.units, c.lec_units, c.lab_units);
      return {
        id: c.id,
        code: c.code,
        title: c.title,
        instructor: c.instructor || '',
        units: Number(c.units),
        lec: lecUnits,
        lab: labUnits,
        hours: lecUnits * perUnit.lecture + labUnits * perUnit.laboratory,
        meetings: meetings.filter((m) => m.classId === c.id),
      };
    }),
  };
}

/** The logo as an embedded image, or null when the file is missing or unreadable. */
async function embedLogo(pdf) {
  let bytes;
  try {
    bytes = await fs.readFile(LOGO_FILE);
  } catch {
    return null;
  }
  try { return await pdf.embedPng(bytes); } catch { /* not a PNG */ }
  try { return await pdf.embedJpg(bytes); } catch { return null; }
}

/** Builds the PDF. Returns { bytes, fileName }. */
async function buildRegistrationPdf(user) {
  const reg = await getMyRegistration(user);
  if (!reg.available) {
    throw new AppError(409, 'Your registration form becomes available once you are enrolled and assigned to a section.');
  }
  const form = await formDetails(user, reg.term.id);

  const pdf = await PDFDocument.create();
  const fullName = [reg.student.firstName, reg.student.middleName, reg.student.lastName].filter(Boolean).join(' ');
  const listName = `${reg.student.lastName}, ${[reg.student.firstName, reg.student.middleName].filter(Boolean).join(' ')}`;
  pdf.setTitle(`Registration form – ${reg.student.studentNumber}`);
  pdf.setAuthor(reg.campus.office);
  pdf.setCreator('IskoolarLink');

  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(pdf);
  const ink = rgb(0.13, 0.15, 0.14);
  const green = rgb(0.07, 0.24, 0.17);
  const muted = rgb(0.4, 0.45, 0.43);
  const line = rgb(0.72, 0.76, 0.74);
  const soft = rgb(0.93, 0.96, 0.94);
  const labTint = rgb(0.99, 0.95, 0.86);

  // The standard PDF fonts only know Western characters; anything else
  // (for example an emoji typed in a name) is replaced, never crashes.
  const safe = (text, font) => [...String(text ?? '')].map((ch) => {
    try { font.encodeText(ch); return ch; } catch { return '?'; }
  }).join('');
  /** Cuts text to fit a width, adding "…" when it is too long. */
  const fit = (text, font, size, width) => {
    let value = safe(text, font);
    if (font.widthOfTextAtSize(value, size) <= width) return value;
    while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > width) value = value.slice(0, -1);
    return `${value}…`;
  };
  const num = (n, places = 0) => (places ? n.toFixed(places) : (Number.isInteger(n) ? String(n) : n.toFixed(1)));

  const pageSize = [612, 792]; // US Letter, in points (72 per inch)
  const margin = 36;
  const right = pageSize[0] - margin;
  const width = right - margin;
  let page;
  const draw = (value, x, y, size, font = regular, color = ink) =>
    page.drawText(safe(value, font), { x, y, size, font, color });
  const center = (value, x, w, y, size, font = regular, color = ink) => {
    const t = safe(value, font);
    page.drawText(t, { x: x + (w - font.widthOfTextAtSize(t, size)) / 2, y, size, font, color });
  };
  const box = (x, y, w, h, fill) => page.drawRectangle({
    x, y, width: w, height: h, borderColor: line, borderWidth: 0.7, ...(fill ? { color: fill } : {}),
  });

  const [schoolYear, semester] = reg.term.label.replace('AY ', '').split(' · ');
  const printed = new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

  /** University header, shared by both pages. Returns the y below it. */
  const heading = (title) => {
    let y = pageSize[1] - margin;
    const logoSize = 50;
    let textX = margin;
    if (logo) {
      const scale = logoSize / Math.max(logo.width, logo.height);
      page.drawImage(logo, { x: margin, y: y - logoSize, width: logo.width * scale, height: logo.height * scale });
      textX = margin + logoSize + 10;
    }
    draw(reg.campus.university.toUpperCase(), textX, y - 14, 14, bold, green);
    if (reg.campus.campus) draw(reg.campus.campus, textX, y - 28, 10, regular, ink);
    draw(reg.campus.office.toUpperCase(), textX, y - 41, 7.5, bold, muted);
    y -= logoSize + 14;
    page.drawLine({ start: { x: margin, y }, end: { x: right, y }, thickness: 1.2, color: green });
    y -= 20;
    center(title, margin, width, y, 13, bold, green);
    return y - 16;
  };

  // =================================================== page 1: the form
  page = pdf.addPage(pageSize);
  let y = heading('REGISTRATION FORM');

  // ---- student information: two columns of label / value ----
  const info = [
    [['Student number', reg.student.studentNumber], ['Semester', semester || '']],
    [['Student name', listName], ['School year', schoolYear || '']],
    [['Course', reg.program.programName], ['Year level', YEAR_WORD[reg.program.yearLevel] || '']],
    [['Major', '—'], ['Section', reg.enrollment.sectionName]],
    [['Address', form.address || '—'], ['Date printed', printed]],
  ];
  const rowH = 16;
  const infoH = info.length * rowH + 8;
  box(margin, y - infoH, width, infoH);
  const colA = margin + 8;
  const colB = margin + width * 0.64;
  info.forEach(([a, b], i) => {
    const ry = y - 14 - i * rowH;
    draw(a[0].toUpperCase(), colA, ry, 6.5, bold, muted);
    draw(fit(a[1], bold, 9, colB - colA - 90), colA + 78, ry, 9, bold);
    draw(b[0].toUpperCase(), colB, ry, 6.5, bold, muted);
    draw(fit(b[1], bold, 9, right - colB - 70), colB + 62, ry, 9, bold);
  });
  y -= infoH + 14;

  // ---- subjects: one row per subject ----
  const cols = [
    { label: 'SCHEDULE\nCODE', w: 56, align: 'center' },
    { label: 'SECTION', w: 54, align: 'center' },
    { label: 'COURSE\nCODE', w: 62, align: 'left' },
    { label: 'COURSE DESCRIPTION', w: width - 56 - 54 - 62 - 42 - 34 - 34 - 40, align: 'left' },
    { label: 'UNITS', w: 42, align: 'center' },
    { label: 'LEC', w: 34, align: 'center' },
    { label: 'LAB', w: 34, align: 'center' },
    { label: 'HOUR', w: 40, align: 'center' },
  ];
  let cx = margin;
  for (const c of cols) { c.x = cx; cx += c.w; }
  const cell = (c, value, ry, size, font = regular, color = ink) => {
    const t = fit(value, font, size, c.w - 8);
    if (c.align === 'center') center(t, c.x, c.w, ry, size, font, color);
    else draw(t, c.x + 4, ry, size, font, color);
  };
  const tableHeader = () => {
    const h = 24;
    box(margin, y - h, width, h, soft);
    for (const c of cols) {
      const parts = c.label.split('\n');
      parts.forEach((p, i) => center(p, c.x, c.w, y - (parts.length === 1 ? 15 : 10 + i * 8), 6.5, bold, green));
      if (c.x > margin) page.drawLine({ start: { x: c.x, y }, end: { x: c.x, y: y - h }, thickness: 0.7, color: line });
    }
    y -= h;
  };
  tableHeader();

  const bodyH = 18;
  for (const r of form.rows) {
    if (y - bodyH < margin + 170) { // keep room for totals, validation and signature
      page = pdf.addPage(pageSize);
      y = heading('REGISTRATION FORM (continued)');
      tableHeader();
    }
    box(margin, y - bodyH, width, bodyH);
    for (const c of cols) if (c.x > margin) page.drawLine({ start: { x: c.x, y }, end: { x: c.x, y: y - bodyH }, thickness: 0.7, color: line });
    const ry = y - 12;
    cell(cols[0], String(r.id).padStart(6, '0'), ry, 8);
    cell(cols[1], reg.enrollment.sectionName, ry, 8);
    cell(cols[2], r.code, ry, 8, bold, green);
    cell(cols[3], r.title, ry, 8);
    cell(cols[4], num(r.units, 2), ry, 8);
    cell(cols[5], num(r.lec), ry, 8);
    cell(cols[6], num(r.lab), ry, 8);
    cell(cols[7], num(r.hours), ry, 8);
    y -= bodyH;
  }
  // totals row
  const total = (key) => form.rows.reduce((s, r) => s + r[key], 0);
  box(margin, y - bodyH, width, bodyH, soft);
  draw(`TOTAL: ${form.rows.length} SUBJECT${form.rows.length === 1 ? '' : 'S'}`, margin + 6, y - 12, 7.5, bold, green);
  cell(cols[4], num(total('units'), 2), y - 12, 8, bold, green);
  cell(cols[5], num(total('lec')), y - 12, 8, bold, green);
  cell(cols[6], num(total('lab')), y - 12, 8, bold, green);
  cell(cols[7], num(total('hours')), y - 12, 8, bold, green);
  y -= bodyH + 14;

  draw(`Total units: ${num(total('units'), 2)}     Total hours per week: ${num(total('hours'))}`, margin, y, 9, bold);
  y -= 22;

  // ---- signature (left) and validation box (right) ----
  const valW = 220;
  const valH = 86;
  const valX = right - valW;
  box(valX, y - valH, valW, valH);
  center('REGISTERED', valX, valW, y - 20, 14, bold, green);
  const validated = form.validatedAt
    ? new Date(form.validatedAt).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' })
    : '—';
  [['Validation no.', reg.enrollment.referenceNo], ['Validated by', form.validatedBy || '—'], ['Date', validated]]
    .forEach(([label, value], i) => {
      const ry = y - 40 - i * 14;
      draw(label.toUpperCase(), valX + 10, ry, 6.5, bold, muted);
      draw(fit(value, regular, 8.5, valW - 92), valX + 82, ry, 8.5);
    });

  const sigY = y - valH + 18;
  page.drawLine({ start: { x: margin, y: sigY }, end: { x: margin + 220, y: sigY }, thickness: 0.8, color: ink });
  center(fullName, margin, 220, sigY + 4, 9, bold);
  center("STUDENT'S SIGNATURE", margin, 220, sigY - 11, 7, bold, muted);
  y -= valH + 22;

  draw(fit(`Generated by IskoolarLink on ${printed}. Issued electronically by the ${reg.campus.office}. Retain a copy for your records.`,
    regular, 7.5, width), margin, Math.max(y, margin), 7.5, regular, muted);

  // =================================================== page 2: weekly grid
  const meetings = form.rows.flatMap((r) => r.meetings.map((m) => ({ ...m, code: r.code, instructor: r.instructor })));
  if (meetings.length) {
    page = pdf.addPage(pageSize);
    y = heading('CLASS SCHEDULE');
    center(`${fullName} · ${reg.student.studentNumber} · ${reg.enrollment.sectionName} · ${semester || ''}, AY ${schoolYear || ''}`,
      margin, width, y, 8.5, regular, muted);
    y -= 16;

    const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const first = Math.floor(Math.min(...meetings.map((m) => toMin(m.start))) / 60) * 60;
    const last = Math.ceil(Math.max(...meetings.map((m) => toMin(m.end))) / 60) * 60;
    const days = meetings.some((m) => m.day === 7) ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6];
    const timeW = 58;
    const dayW = (width - timeW) / days.length;
    const headH = 18;
    const slots = (last - first) / 30;
    const slotH = Math.min(24, (y - headH - margin - 24) / slots);
    const top = y;
    const gridBottom = top - headH - slots * slotH;
    const clock = (min) => {
      const h = Math.floor(min / 60);
      return `${((h + 11) % 12) + 1}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    };

    // header row and time column
    box(margin, top - headH, width, headH, soft);
    center('TIME', margin, timeW, top - 12, 7, bold, green);
    days.forEach((d, i) => center(LONG_DAYS[d], margin + timeW + i * dayW, dayW, top - 12, 7, bold, green));
    for (let s = 0; s <= slots; s += 1) {
      const ly = top - headH - s * slotH;
      page.drawLine({ start: { x: margin, y: ly }, end: { x: right, y: ly }, thickness: s % 2 === 0 ? 0.7 : 0.3, color: line });
      if (s < slots && s % 2 === 0) draw(clock(first + s * 30), margin + 6, ly - 10, 7, regular, muted);
    }
    for (let i = 0; i <= days.length; i += 1) {
      const lx = margin + timeW + i * dayW;
      page.drawLine({ start: { x: lx, y: top }, end: { x: lx, y: gridBottom }, thickness: 0.7, color: line });
    }
    page.drawLine({ start: { x: margin, y: top }, end: { x: margin, y: gridBottom }, thickness: 0.7, color: line });
    page.drawLine({ start: { x: right, y: top }, end: { x: right, y: gridBottom }, thickness: 0.7, color: line });

    // one block per meeting
    for (const m of meetings) {
      const col = days.indexOf(m.day);
      if (col < 0) continue;
      const bx = margin + timeW + col * dayW + 2;
      const by = top - headH - ((toMin(m.end) - first) / 30) * slotH + 1;
      const bh = ((toMin(m.end) - toMin(m.start)) / 30) * slotH - 2;
      const isLab = m.type === 'laboratory';
      page.drawRectangle({ x: bx, y: by, width: dayW - 4, height: bh, color: isLab ? labTint : soft, borderColor: green, borderWidth: 0.6 });
      const lines = [
        [m.code, bold, 7.5, green],
        [`${isLab ? 'Lab' : 'Lec'} · ${m.roomCode}`, regular, 6.5, ink],
        [timeRange(m.start, m.end), regular, 6, muted],
      ];
      if (m.instructor) lines.push([m.instructor, regular, 6, ink]);
      let ty = by + bh - 9;
      for (const [value, font, size, color] of lines) {
        if (ty < by + 2) break;
        draw(fit(value, font, size, dayW - 10), bx + 4, ty, size, font, color);
        ty -= size + 2.5;
      }
    }

    draw('Lec = lecture · Lab = laboratory. Instructors are shown when the school has entered them.', margin, gridBottom - 14, 7, regular, muted);
  }

  const bytes = await pdf.save();
  return { bytes, fileName: `registration-form-${reg.student.studentNumber}.pdf` };
}

module.exports = { getMyRegistration, buildRegistrationPdf, scheduleLines };