// backend/services/registrationService.js
// The student's official registration form (S09 / S09R).
// It is available only when the student is ENROLLED for the current term
// and seated in a section. The PDF is built on the server with pdf-lib
// (no browser tricks), from the same data as Academic information.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const AppError = require('../utils/AppError');
const { getSettings } = require('./settingsService');
const { getMyAcademic } = require('./academicService');

const SHORT_DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year' };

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

/** Builds the PDF. Returns { bytes, fileName }. */
async function buildRegistrationPdf(user) {
  const reg = await getMyRegistration(user);
  if (!reg.available) {
    throw new AppError(409, 'Your registration form becomes available once you are enrolled and assigned to a section.');
  }

  const pdf = await PDFDocument.create();
  const fullName = [reg.student.firstName, reg.student.middleName, reg.student.lastName].filter(Boolean).join(' ');
  pdf.setTitle(`Registration form – ${reg.student.studentNumber}`);
  pdf.setAuthor(reg.campus.office);
  pdf.setCreator('IskoolarLink');

  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0.07, 0.24, 0.17);
  const muted = rgb(0.4, 0.45, 0.43);
  const line = rgb(0.85, 0.87, 0.86);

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

  const pageSize = [612, 792]; // US Letter, in points (72 per inch)
  const margin = 48;
  const right = pageSize[0] - margin;
  let page = pdf.addPage(pageSize);
  let y = pageSize[1] - margin;
  const text = (value, x, size, font = regular, color = rgb(0.13, 0.15, 0.14)) =>
    page.drawText(safe(value, font), { x, y, size, font, color });

  // ---- heading ----
  const [year, semester] = reg.term.label.replace('AY ', '').split(' · ');
  text(reg.campus.university.toUpperCase(), margin, 15, bold, green);
  y -= 16;
  if (reg.campus.campus) { text(reg.campus.campus, margin, 10, regular, muted); y -= 13; }
  text(reg.campus.office.toUpperCase(), margin, 8, bold, muted);
  page.drawText('ENROLLED', { x: right - bold.widthOfTextAtSize('ENROLLED', 9), y: pageSize[1] - margin, size: 9, font: bold, color: green });
  y -= 30;
  text('STUDENT REGISTRATION FORM', margin, 16, bold, green);
  y -= 26;
  text(`${fullName}  ·  ${reg.student.studentNumber}  ·  Section ${reg.enrollment.sectionName}`, margin, 11, bold);
  y -= 16;
  text(`${reg.program.programName} · ${reg.program.departmentCode} · AY ${year} / ${semester} · ${YEAR_WORD[reg.program.yearLevel] || ''}`, margin, 9, regular, muted);
  y -= 13;
  text(`Enrollment reference: ${reg.enrollment.referenceNo}`, margin, 9, regular, muted);
  y -= 26;

  // ---- subjects table ----
  const cols = [
    { label: 'CODE', x: margin, w: 70 },
    { label: 'SUBJECT', x: margin + 72, w: 184 },
    { label: 'UNITS', x: margin + 266, w: 36 },
    { label: 'SCHEDULE', x: margin + 306, w: 130 },
    { label: 'ROOM', x: margin + 440, w: right - (margin + 440) },
  ];
  const header = () => {
    for (const c of cols) text(c.label, c.x, 7.5, bold, muted);
    y -= 8;
    page.drawLine({ start: { x: margin, y }, end: { x: right, y }, thickness: 0.8, color: line });
    y -= 14;
  };
  header();

  for (const c of reg.classes) {
    const lines = c.schedule.length ? c.schedule : [{ when: 'To be announced', room: '—' }];
    const rowHeight = 14 * lines.length + 4;
    if (y - rowHeight < margin + 60) { // new page when the table is full
      page = pdf.addPage(pageSize);
      y = pageSize[1] - margin;
      header();
    }
    text(fit(c.code, bold, 9, cols[0].w), cols[0].x, 9, bold, green);
    text(fit(c.title, regular, 9, cols[1].w), cols[1].x, 9);
    text(String(c.units), cols[2].x, 9);
    lines.forEach((l, i) => {
      page.drawText(fit(l.when, regular, 9, cols[3].w), { x: cols[3].x, y: y - i * 14, size: 9, font: regular });
      page.drawText(fit(l.room, regular, 9, cols[4].w), { x: cols[4].x, y: y - i * 14, size: 9, font: regular });
    });
    y -= rowHeight;
    page.drawLine({ start: { x: margin, y: y + 6 }, end: { x: right, y: y + 6 }, thickness: 0.4, color: line });
    y -= 8;
  }

  y -= 6;
  const count = reg.classes.length;
  text(`${count} SUBJECT${count === 1 ? '' : 'S'}  ·  ${reg.totalUnits} TOTAL UNITS`, margin, 10, bold, green);
  y -= 30;
  const issued = new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'long', timeStyle: 'short' });
  text(`Issued electronically by the ${reg.campus.office} on ${issued}. Retain a copy for your records.`, margin, 8, regular, muted);

  const bytes = await pdf.save();
  return { bytes, fileName: `registration-form-${reg.student.studentNumber}.pdf` };
}

module.exports = { getMyRegistration, buildRegistrationPdf, scheduleLines };