// backend/services/reportService.js
// Reports for the registrar (Administrator only), each one viewable on the
// Reports page and downloadable as a PDF built on the server with pdf-lib:
//   1. Enrollees per department   (sorted, highest first)
//   2. Enrollees per program      (per year level, grouped by department)
//   3. Section class list         (the students seated in one section)
// "Enrollees" = students whose application was approved for the term:
// status 'approved' (no section yet) or 'enrolled' (seated in a section).

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const { getSettings } = require('./settingsService');
const { getCurrentTerm, termLabel } = require('./portalService');

const ENROLLEE = "('approved', 'enrolled')";
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };

// ---------------------------------------------------------------- terms
async function listTerms() {
  const [rows] = await pool.query(
    `SELECT id, academic_year, semester, is_current
       FROM academic_terms
      ORDER BY academic_year DESC, FIELD(semester, 'midyear', 'second', 'first')`
  );
  return rows.map((t) => ({ id: t.id, label: termLabel(t), isCurrent: Number(t.is_current) === 1 }));
}

/** The chosen term, or the current one. Throws 404 when it doesn't exist. */
async function resolveTerm(termId) {
  if (!termId) {
    const current = await getCurrentTerm();
    if (!current) throw new AppError(404, 'No current term is set. Choose one in Settings.');
    termId = current.id;
  }
  const [[term]] = await pool.query('SELECT id, academic_year, semester FROM academic_terms WHERE id = ?', [termId]);
  if (!term) throw new AppError(404, 'That term was not found.');
  return { id: term.id, label: termLabel(term) };
}

/** What the Reports page needs to fill its filters. */
async function getOptions(termId) {
  const term = await resolveTerm(termId);
  const [sections] = await pool.query(
    `SELECT s.id, s.name, s.year_level AS yearLevel, p.code AS programCode,
            (SELECT COUNT(*) FROM student_enrollments e
              WHERE e.section_id = s.id AND e.status IN ${ENROLLEE}) AS students
       FROM sections s JOIN programs p ON p.id = s.program_id
      WHERE s.term_id = ?
      ORDER BY p.code, s.year_level, s.name`,
    [term.id]
  );
  return {
    term,
    terms: await listTerms(),
    sections: sections.map((s) => ({ ...s, students: Number(s.students) })),
  };
}

// ---------------------------------------------------------------- report 1
async function enrolleesByDepartment(termId) {
  const term = await resolveTerm(termId);
  // Every active department appears, even with zero enrollees, plus any
  // inactive one that still has enrollees this term.
  const [rows] = await pool.query(
    `SELECT d.id, d.code, d.name,
            SUM(e.status = 'approved') AS awaitingSection,
            SUM(e.status = 'enrolled') AS enrolled,
            COUNT(e.id) AS total
       FROM departments d
       LEFT JOIN programs p ON p.department_id = d.id
       LEFT JOIN student_enrollments e
              ON e.program_id = p.id AND e.term_id = ? AND e.status IN ${ENROLLEE}
      GROUP BY d.id, d.code, d.name, d.is_active
     HAVING d.is_active = 1 OR COUNT(e.id) > 0
      ORDER BY total DESC, d.name`,
    [term.id]
  );
  const departments = rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    awaitingSection: Number(r.awaitingSection) || 0,
    enrolled: Number(r.enrolled) || 0,
    total: Number(r.total) || 0,
  }));
  const totals = departments.reduce((t, d) => ({
    awaitingSection: t.awaitingSection + d.awaitingSection,
    enrolled: t.enrolled + d.enrolled,
    total: t.total + d.total,
  }), { awaitingSection: 0, enrolled: 0, total: 0 });
  departments.forEach((d, i) => {
    d.rank = i + 1;
    d.share = totals.total ? Math.round((d.total / totals.total) * 1000) / 10 : 0; // one decimal
  });
  return { term, departments, totals };
}

// ---------------------------------------------------------------- report 2
async function enrolleesByProgram(termId) {
  const term = await resolveTerm(termId);
  const [rows] = await pool.query(
    `SELECT d.id AS departmentId, d.code AS departmentCode, d.name AS departmentName,
            p.id, p.code, p.name, e.year_level AS yearLevel, COUNT(e.id) AS n
       FROM programs p
       JOIN departments d ON d.id = p.department_id
       LEFT JOIN student_enrollments e
              ON e.program_id = p.id AND e.term_id = ? AND e.status IN ${ENROLLEE}
      WHERE p.is_active = 1 OR e.id IS NOT NULL
      GROUP BY d.id, d.code, d.name, p.id, p.code, p.name, e.year_level`,
    [term.id]
  );

  const maxYear = Math.max(4, ...rows.filter((r) => r.yearLevel).map((r) => Number(r.yearLevel)));
  const years = Array.from({ length: maxYear }, (_, i) => i + 1);
  const programs = new Map();
  for (const r of rows) {
    if (!programs.has(r.id)) {
      programs.set(r.id, {
        id: r.id, code: r.code, name: r.name,
        departmentId: r.departmentId, departmentCode: r.departmentCode, departmentName: r.departmentName,
        byYear: Object.fromEntries(years.map((y) => [y, 0])), total: 0,
      });
    }
    if (r.yearLevel) {
      const p = programs.get(r.id);
      p.byYear[r.yearLevel] += Number(r.n);
      p.total += Number(r.n);
    }
  }

  // Group by department; departments and programs sorted by total, highest first.
  const groups = new Map();
  for (const p of programs.values()) {
    if (!groups.has(p.departmentId)) {
      groups.set(p.departmentId, {
        id: p.departmentId, code: p.departmentCode, name: p.departmentName,
        programs: [], byYear: Object.fromEntries(years.map((y) => [y, 0])), total: 0,
      });
    }
    const g = groups.get(p.departmentId);
    g.programs.push(p);
    years.forEach((y) => { g.byYear[y] += p.byYear[y]; });
    g.total += p.total;
  }
  const departments = [...groups.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  departments.forEach((g) => g.programs.sort((a, b) => b.total - a.total || a.code.localeCompare(b.code)));

  const totals = { byYear: Object.fromEntries(years.map((y) => [y, 0])), total: 0 };
  departments.forEach((g) => { years.forEach((y) => { totals.byYear[y] += g.byYear[y]; }); totals.total += g.total; });
  return { term, years, departments, totals };
}

// ---------------------------------------------------------------- report 3
async function sectionClassList(sectionId) {
  const [[section]] = await pool.query(
    `SELECT s.id, s.name, s.year_level AS yearLevel, s.capacity, s.term_id AS termId,
            t.academic_year, t.semester,
            p.code AS programCode, p.name AS programName, d.code AS departmentCode
       FROM sections s
       JOIN academic_terms t ON t.id = s.term_id
       JOIN programs p ON p.id = s.program_id
       JOIN departments d ON d.id = p.department_id
      WHERE s.id = ?`,
    [sectionId]
  );
  if (!section) throw new AppError(404, 'That section was not found.');

  const [students] = await pool.query(
    `SELECT st.student_number AS studentNumber, st.last_name AS lastName, st.first_name AS firstName,
            st.middle_name AS middleName, st.gender, u.email
       FROM student_enrollments e
       JOIN students st ON st.id = e.student_id
       JOIN users u ON u.id = st.user_id
      WHERE e.section_id = ? AND e.status IN ${ENROLLEE}
      ORDER BY st.last_name, st.first_name, st.middle_name`,
    [sectionId]
  );
  return {
    section: {
      id: section.id,
      name: section.name,
      yearLevel: section.yearLevel,
      yearWord: YEAR_WORD[section.yearLevel] || `Year ${section.yearLevel}`,
      capacity: section.capacity,
      programCode: section.programCode,
      programName: section.programName,
      departmentCode: section.departmentCode,
      termLabel: termLabel(section),
    },
    students: students.map((s, i) => ({ no: i + 1, ...s })),
  };
}

// ================================================================ PDF
/**
 * Builds a simple, printable table report.
 * columns: [{ label, width, align?: 'left'|'right' }]   (widths in points)
 * rows:    [{ cells: [...], bold?: boolean, shade?: boolean }]
 */
async function buildTablePdf({ title, subtitle, columns, rows, notes = [], generatedBy, landscape = false }) {
  const settings = await getSettings(['campus_university_name', 'campus_name', 'registrar_office_name']);
  const university = settings.campus_university_name || 'Cavite State University';
  const campus = settings.campus_name || '';
  const office = settings.registrar_office_name || 'Office of the Registrar';

  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setAuthor(office);
  pdf.setCreator('IskoolarLink');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0.07, 0.24, 0.17);
  const muted = rgb(0.4, 0.45, 0.43);
  const ink = rgb(0.13, 0.15, 0.14);
  const line = rgb(0.85, 0.87, 0.86);
  const shade = rgb(0.94, 0.96, 0.95);

  // The standard fonts only know Western characters; others become "?".
  const safe = (text, font) => [...String(text ?? '')].map((ch) => {
    try { font.encodeText(ch); return ch; } catch { return '?'; }
  }).join('');
  const fit = (text, font, size, width) => {
    let value = safe(text, font);
    if (font.widthOfTextAtSize(value, size) <= width) return value;
    while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > width) value = value.slice(0, -1);
    return `${value}…`;
  };

  const pageSize = landscape ? [792, 612] : [612, 792]; // US Letter
  const margin = 48;
  const right = pageSize[0] - margin;
  const generatedAt = new Date().toLocaleString('en-PH', {
    timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });

  // Column x positions, scaled to fill the usable width.
  const usable = right - margin;
  const scale = usable / columns.reduce((s, c) => s + c.width, 0);
  let cx = margin;
  const cols = columns.map((c) => { const col = { ...c, x: cx, w: c.width * scale }; cx += col.w; return col; });

  let page;
  let y;
  const pages = [];
  const draw = (value, x, size, font = regular, color = ink) => page.drawText(safe(value, font), { x, y, size, font, color });
  const cell = (value, col, size, font, color) => {
    const pad = 4;
    const textValue = fit(value, font, size, col.w - pad * 2);
    const x = col.align === 'right' ? col.x + col.w - pad - font.widthOfTextAtSize(textValue, size) : col.x + pad;
    page.drawText(textValue, { x, y, size, font, color });
  };

  const newPage = (first) => {
    page = pdf.addPage(pageSize);
    pages.push(page);
    y = pageSize[1] - margin;
    if (first) {
      draw(university.toUpperCase(), margin, 14, bold, green);
      y -= 15;
      if (campus) { draw(campus, margin, 10, regular, muted); y -= 13; }
      draw(office.toUpperCase(), margin, 8, bold, muted);
      y -= 28;
      draw(title.toUpperCase(), margin, 15, bold, green);
      y -= 17;
      draw(subtitle, margin, 10, regular, muted);
      y -= 24;
    } else {
      draw(`${title} (continued)`, margin, 10, bold, green);
      y -= 22;
    }
    // table header
    page.drawRectangle({ x: margin, y: y - 6, width: usable, height: 18, color: green });
    for (const c of cols) cell(c.label.toUpperCase(), c, 7.5, bold, rgb(1, 1, 1));
    y -= 22;
  };

  newPage(true);
  const rowHeight = 17;
  for (const r of rows) {
    if (y - rowHeight < margin + 30) newPage(false);
    if (r.shade) page.drawRectangle({ x: margin, y: y - 5, width: usable, height: rowHeight, color: shade });
    r.cells.forEach((value, i) => cell(value, cols[i], 9, r.bold ? bold : regular, r.bold ? green : ink));
    y -= 5;
    page.drawLine({ start: { x: margin, y }, end: { x: right, y }, thickness: 0.5, color: line });
    y -= rowHeight - 5;
  }

  if (notes.length) {
    y -= 8;
    for (const n of notes) {
      if (y < margin + 30) newPage(false);
      draw(n, margin, 8.5, regular, muted);
      y -= 12;
    }
  }

  // footer on every page
  pages.forEach((p, i) => {
    const footer = safe(`Generated ${generatedAt} by ${generatedBy} · IskoolarLink`, regular);
    const pageNo = `Page ${i + 1} of ${pages.length}`;
    p.drawText(footer, { x: margin, y: margin - 20, size: 7.5, font: regular, color: muted });
    p.drawText(pageNo, { x: right - regular.widthOfTextAtSize(pageNo, 7.5), y: margin - 20, size: 7.5, font: regular, color: muted });
  });

  return pdf.save();
}

/** A file name without spaces or odd characters, e.g. "enrollees-per-department_AY-2026-2027-first.pdf". */
function fileName(prefix, label) {
  const tail = String(label).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${prefix}_${tail}.pdf`;
}

async function departmentPdf(termId, generatedBy) {
  const r = await enrolleesByDepartment(termId);
  const rows = r.departments.map((d, i) => ({
    shade: i % 2 === 1,
    cells: [d.rank, d.code, d.name, d.enrolled, d.awaitingSection, d.total, `${d.share.toFixed(1)}%`],
  }));
  rows.push({ bold: true, cells: ['', '', 'Total', r.totals.enrolled, r.totals.awaitingSection, r.totals.total, r.totals.total ? '100.0%' : '0.0%'] });
  const bytes = await buildTablePdf({
    title: 'Enrollees per department',
    subtitle: `${r.term.label} · sorted by number of enrollees, highest first`,
    columns: [
      { label: 'Rank', width: 36, align: 'right' },
      { label: 'Code', width: 50 },
      { label: 'Department', width: 210 },
      { label: 'With section', width: 66, align: 'right' },
      { label: 'No section', width: 66, align: 'right' },
      { label: 'Total', width: 48, align: 'right' },
      { label: 'Share', width: 48, align: 'right' },
    ],
    rows,
    notes: ['Enrollees are students whose application was approved for this term.',
      '"With section" = enrolled and seated in a section; "No section" = approved, waiting for a section.'],
    generatedBy,
  });
  return { bytes, fileName: fileName('enrollees-per-department', r.term.label), term: r.term };
}

async function programPdf(termId, generatedBy) {
  const r = await enrolleesByProgram(termId);
  const yearCols = r.years.map((y) => ({ label: `Yr ${y}`, width: 36, align: 'right' }));
  const rows = [];
  for (const d of r.departments) {
    rows.push({ shade: true, bold: true, cells: [d.code, d.name, ...r.years.map((y) => d.byYear[y]), d.total] });
    for (const p of d.programs) rows.push({ cells: [`  ${p.code}`, p.name, ...r.years.map((y) => p.byYear[y]), p.total] });
  }
  rows.push({ bold: true, cells: ['', 'Total', ...r.years.map((y) => r.totals.byYear[y]), r.totals.total] });
  const bytes = await buildTablePdf({
    title: 'Enrollees per program',
    subtitle: `${r.term.label} · by year level, departments sorted by number of enrollees`,
    columns: [
      { label: 'Code', width: 62 },
      { label: 'Program', width: 220 },
      ...yearCols,
      { label: 'Total', width: 46, align: 'right' },
    ],
    rows,
    notes: ['Enrollees are students whose application was approved for this term (with or without a section).'],
    generatedBy,
  });
  return { bytes, fileName: fileName('enrollees-per-program', r.term.label), term: r.term };
}

async function sectionPdf(sectionId, generatedBy) {
  const r = await sectionClassList(sectionId);
  const s = r.section;
  const rows = r.students.map((st, i) => ({
    shade: i % 2 === 1,
    cells: [st.no, st.studentNumber || '—', st.lastName, st.firstName, st.middleName || '', st.gender || '—', ''],
  }));
  const bytes = await buildTablePdf({
    title: `Class list · Section ${s.name}`,
    subtitle: `${s.programCode} · ${s.yearWord} · ${s.termLabel} · ${r.students.length} of ${s.capacity} seats`,
    columns: [
      { label: 'No.', width: 30, align: 'right' },
      { label: 'Student no.', width: 76 },
      { label: 'Last name', width: 110 },
      { label: 'First name', width: 110 },
      { label: 'Middle name', width: 90 },
      { label: 'Gender', width: 92 },
      { label: 'Signature', width: 64 },
    ],
    rows,
    notes: [
      `${s.programName} (${s.departmentCode})`,
      ...(rows.length ? [] : ['No students are assigned to this section yet.']),
    ],
    generatedBy,
  });
  return { bytes, fileName: fileName(`class-list_${s.programCode}-${s.name}`, s.termLabel), section: s };
}

module.exports = {
  getOptions,
  enrolleesByDepartment,
  enrolleesByProgram,
  sectionClassList,
  departmentPdf,
  programPdf,
  sectionPdf,
};