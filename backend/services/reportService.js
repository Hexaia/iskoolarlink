// backend/services/reportService.js
// Reports for the registrar (Administrator only), each one viewable on the
// Reports page and downloadable as a PDF built on the server with pdf-lib:
//   1. Enrollees per department   (sorted, highest first)
//   2. Enrollees per program      (per year level, grouped by department)
//   3. Section class list         (the students seated in one section)
//   4. Enrolled students          (one searchable list of every enrollee)
// "Enrollees" = students whose application was approved for the term:
// status 'approved' (no section yet) or 'enrolled' (seated in a section).
// Every report takes the same optional filters (revision 12): department,
// program, year level, section status and a search text. The PDF uses the
// same filters as the page, and its subtitle says which ones were used.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { pool } = require('../config/db');
const AppError = require('../utils/AppError');
const { getSettings } = require('./settingsService');
const { getCurrentTerm, termLabel } = require('./portalService');

const ENROLLEE = "('approved', 'enrolled')";
const YEAR_WORD = { 1: 'First year', 2: 'Second year', 3: 'Third year', 4: 'Fourth year', 5: 'Fifth year', 6: 'Sixth year' };

const PAGE_SIZE = 25;
const SHORT_YEAR = { 1: '1st year', 2: '2nd year', 3: '3rd year', 4: '4th year', 5: '5th year', 6: '6th year' };

// ---------------------------------------------------------------- filters
/** The filters from the query string, cleaned. Anything unknown is ignored. */
function readFilters(query = {}) {
  const int = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
  const year = int(query.yearLevel);
  return {
    departmentId: int(query.departmentId),
    programId: int(query.programId),
    yearLevel: year && year >= 1 && year <= 6 ? year : null,
    sectionStatus: ['with', 'without'].includes(query.sectionStatus) ? query.sectionStatus : '',
    q: String(query.q ?? '').trim().replace(/\s+/g, ' ').slice(0, 100),
    page: Math.max(1, int(query.page) || 1),
  };
}

/** True when the search text is empty or found in one of the texts. */
function matches(q, ...texts) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return texts.some((t) => String(t ?? '').toLowerCase().includes(needle));
}

/** "DIT · BSIT · 2nd year · with a section · search “cruz”" for PDF subtitles ('' = no filters). */
async function describeFilters(f) {
  const parts = [];
  if (f.departmentId) {
    const [[d]] = await pool.query('SELECT code FROM departments WHERE id = ?', [f.departmentId]);
    if (d) parts.push(d.code);
  }
  if (f.programId) {
    const [[p]] = await pool.query('SELECT code FROM programs WHERE id = ?', [f.programId]);
    if (p) parts.push(p.code);
  }
  if (f.yearLevel) parts.push(SHORT_YEAR[f.yearLevel]);
  if (f.sectionStatus === 'with') parts.push('with a section');
  if (f.sectionStatus === 'without') parts.push('waiting for a section');
  if (f.q) parts.push(`search “${f.q}”`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------- terms
async function listTerms() {
  const [rows] = await pool.query(
    `SELECT id, academic_year, semester, is_current
       FROM academic_terms
      ORDER BY academic_year DESC, FIELD(semester, 'midyear', 'second', 'first')`
  );
  return rows.map((t) => ({
    id: t.id, label: termLabel(t), academicYear: t.academic_year, semester: t.semester,
    isCurrent: Number(t.is_current) === 1,
  }));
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
    `SELECT s.id, s.name, s.year_level AS yearLevel, p.id AS programId, p.code AS programCode,
            p.department_id AS departmentId,
            (SELECT COUNT(*) FROM student_enrollments e
              WHERE e.section_id = s.id AND e.status IN ${ENROLLEE}) AS students
       FROM sections s JOIN programs p ON p.id = s.program_id
      WHERE s.term_id = ?
      ORDER BY p.code, s.year_level, s.name`,
    [term.id]
  );
  // For the Department and Program dropdowns.
  const [departments] = await pool.query('SELECT id, code, name FROM departments ORDER BY code');
  const [programs] = await pool.query(
    'SELECT id, code, name, department_id AS departmentId FROM programs ORDER BY code'
  );
  return {
    term,
    terms: await listTerms(),
    departments,
    programs,
    sections: sections.map((s) => ({ ...s, students: Number(s.students) })),
  };
}

// ---------------------------------------------------------------- report 1
/**
 * Filters: yearLevel (counts only that year), q (department code or name).
 * Rank and share are worked out over every department (for the year level
 * chosen), so a search only hides rows; the totals add up the rows shown.
 */
async function enrolleesByDepartment(termId, filters = {}) {
  const f = { ...readFilters(), ...filters };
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
             ${f.yearLevel ? 'AND e.year_level = ?' : ''}
      GROUP BY d.id, d.code, d.name, d.is_active
     HAVING d.is_active = 1 OR COUNT(e.id) > 0
      ORDER BY total DESC, d.name`,
    f.yearLevel ? [term.id, f.yearLevel] : [term.id]
  );
  const all = rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    awaitingSection: Number(r.awaitingSection) || 0,
    enrolled: Number(r.enrolled) || 0,
    total: Number(r.total) || 0,
  }));
  const sum = (list) => list.reduce((t, d) => ({
    awaitingSection: t.awaitingSection + d.awaitingSection,
    enrolled: t.enrolled + d.enrolled,
    total: t.total + d.total,
  }), { awaitingSection: 0, enrolled: 0, total: 0 });
  const overall = sum(all);
  all.forEach((d, i) => {
    d.rank = i + 1;
    d.share = overall.total ? Math.round((d.total / overall.total) * 1000) / 10 : 0; // one decimal
  });
  const departments = all.filter((d) => matches(f.q, d.code, d.name));
  const totals = sum(departments);
  totals.share = overall.total ? Math.round((totals.total / overall.total) * 1000) / 10 : 0;
  return { term, departments, totals, shown: departments.length, count: all.length, filters: f };
}

// ---------------------------------------------------------------- report 2
/**
 * Filters: departmentId (only that department), yearLevel (only that year's
 * column), q (program code or name). Totals add up the rows shown.
 */
async function enrolleesByProgram(termId, filters = {}) {
  const f = { ...readFilters(), ...filters };
  const term = await resolveTerm(termId);
  const [allRows] = await pool.query(
    `SELECT d.id AS departmentId, d.code AS departmentCode, d.name AS departmentName,
            p.id, p.code, p.name, e.year_level AS yearLevel, COUNT(e.id) AS n
       FROM programs p
       JOIN departments d ON d.id = p.department_id
       LEFT JOIN student_enrollments e
              ON e.program_id = p.id AND e.term_id = ? AND e.status IN ${ENROLLEE}
      WHERE (p.is_active = 1 OR e.id IS NOT NULL) ${f.departmentId ? 'AND d.id = ?' : ''}
      GROUP BY d.id, d.code, d.name, p.id, p.code, p.name, e.year_level`,
    f.departmentId ? [term.id, f.departmentId] : [term.id]
  );
  const count = new Set(allRows.map((r) => r.id)).size;
  const rows = allRows.filter((r) => matches(f.q, r.code, r.name));

  const maxYear = Math.max(4, ...rows.filter((r) => r.yearLevel).map((r) => Number(r.yearLevel)));
  const years = f.yearLevel ? [f.yearLevel] : Array.from({ length: maxYear }, (_, i) => i + 1);
  const programs = new Map();
  for (const r of rows) {
    if (!programs.has(r.id)) {
      programs.set(r.id, {
        id: r.id, code: r.code, name: r.name,
        departmentId: r.departmentId, departmentCode: r.departmentCode, departmentName: r.departmentName,
        byYear: Object.fromEntries(years.map((y) => [y, 0])), total: 0,
      });
    }
    if (r.yearLevel && years.includes(Number(r.yearLevel))) {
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
  return { term, years, departments, totals, shown: programs.size, count, filters: f };
}

// ---------------------------------------------------------------- report 3
/** Filter: q (student number, name or email). Each student keeps their number in the full list. */
async function sectionClassList(sectionId, filters = {}) {
  const f = { ...readFilters(), ...filters };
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
    students: students
      .map((s, i) => ({ no: i + 1, ...s }))
      .filter((s) => matches(f.q, s.studentNumber, s.lastName, s.firstName, s.middleName,
        `${s.firstName} ${s.lastName}`, `${s.lastName}, ${s.firstName}`, s.email)),
    count: students.length,
    filters: f,
  };
}

// ---------------------------------------------------------------- report 4
/**
 * Every enrollee of the term, A–Z, with their program, year and section.
 * Filters: departmentId, programId, yearLevel, sectionStatus ('with' = seated
 * or enrolled as irregular, 'without' = approved, waiting), q (number or name).
 * Returns one page of 25, or every row when all = true (for the PDF).
 */
async function enrolledStudents(termId, filters = {}, { all = false } = {}) {
  const f = { ...readFilters(), ...filters };
  const term = await resolveTerm(termId);
  const where = ['e.term_id = ?', `e.status IN ${ENROLLEE}`];
  const params = [term.id];
  if (f.departmentId) { where.push('d.id = ?'); params.push(f.departmentId); }
  if (f.programId) { where.push('p.id = ?'); params.push(f.programId); }
  if (f.yearLevel) { where.push('e.year_level = ?'); params.push(f.yearLevel); }
  if (f.sectionStatus === 'with') where.push("e.status = 'enrolled'");
  if (f.sectionStatus === 'without') where.push("e.status = 'approved'");
  if (f.q) {
    where.push(`(st.student_number LIKE ? OR st.last_name LIKE ? OR st.first_name LIKE ?
                 OR CONCAT(st.first_name, ' ', st.last_name) LIKE ? OR CONCAT(st.last_name, ', ', st.first_name) LIKE ?)`);
    params.push(...Array(5).fill(`%${f.q}%`));
  }
  const from = `FROM student_enrollments e
       JOIN students st ON st.id = e.student_id
       JOIN programs p ON p.id = e.program_id
       JOIN departments d ON d.id = p.department_id
       LEFT JOIN sections sec ON sec.id = e.section_id
      WHERE ${where.join(' AND ')}`;

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${from}`, params);
  const pages = Math.max(1, Math.ceil(Number(total) / PAGE_SIZE));
  const page = Math.min(f.page, pages);
  const [rows] = await pool.query(
    `SELECT st.id AS studentId, st.student_number AS studentNumber, st.last_name AS lastName,
            st.first_name AS firstName, st.middle_name AS middleName, e.year_level AS yearLevel,
            e.status, e.is_irregular AS isIrregular, sec.name AS sectionName,
            p.code AS programCode, d.code AS departmentCode
       ${from}
      ORDER BY st.last_name, st.first_name, st.middle_name, st.id
      ${all ? 'LIMIT 5000' : 'LIMIT ? OFFSET ?'}`,
    all ? params : [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE]
  );
  return {
    term,
    students: rows.map((r) => ({
      ...r,
      isIrregular: Number(r.isIrregular) === 1,
      section: r.sectionName || (Number(r.isIrregular) === 1 && r.status === 'enrolled' ? 'Irregular' : ''),
    })),
    total: Number(total),
    page,
    pages,
    pageSize: PAGE_SIZE,
    filters: f,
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

async function departmentPdf(termId, filters, generatedBy) {
  const r = await enrolleesByDepartment(termId, filters);
  const filterText = await describeFilters(r.filters);
  const rows = r.departments.map((d, i) => ({
    shade: i % 2 === 1,
    cells: [d.rank, d.code, d.name, d.enrolled, d.awaitingSection, d.total, `${d.share.toFixed(1)}%`],
  }));
  rows.push({ bold: true, cells: ['', '', r.shown < r.count ? `Total (${r.shown} of ${r.count})` : 'Total', r.totals.enrolled, r.totals.awaitingSection, r.totals.total, `${r.totals.share.toFixed(1)}%`] });
  const bytes = await buildTablePdf({
    title: 'Enrollees per department',
    subtitle: `${r.term.label}${filterText ? ` · ${filterText}` : ''} · sorted by number of enrollees, highest first`,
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

async function programPdf(termId, filters, generatedBy) {
  const r = await enrolleesByProgram(termId, filters);
  const filterText = await describeFilters(r.filters);
  const yearCols = r.years.map((y) => ({ label: `Yr ${y}`, width: 36, align: 'right' }));
  const rows = [];
  for (const d of r.departments) {
    rows.push({ shade: true, bold: true, cells: [d.code, d.name, ...r.years.map((y) => d.byYear[y]), d.total] });
    for (const p of d.programs) rows.push({ cells: [`  ${p.code}`, p.name, ...r.years.map((y) => p.byYear[y]), p.total] });
  }
  rows.push({ bold: true, cells: ['', 'Total', ...r.years.map((y) => r.totals.byYear[y]), r.totals.total] });
  const bytes = await buildTablePdf({
    title: 'Enrollees per program',
    subtitle: `${r.term.label}${filterText ? ` · ${filterText}` : ''} · by year level, departments sorted by number of enrollees`,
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

async function sectionPdf(sectionId, filters, generatedBy) {
  const r = await sectionClassList(sectionId, filters);
  const s = r.section;
  const searchText = r.filters.q ? ` · search “${r.filters.q}”: ${r.students.length} of ${r.count}` : '';
  const rows = r.students.map((st, i) => ({
    shade: i % 2 === 1,
    cells: [st.no, st.studentNumber || '—', st.lastName, st.firstName, st.middleName || '', st.gender || '—', ''],
  }));
  const bytes = await buildTablePdf({
    title: `Class list · Section ${s.name}`,
    subtitle: `${s.programCode} · ${s.yearWord} · ${s.termLabel} · ${r.count} of ${s.capacity} seats${searchText}`,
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
      ...(rows.length ? [] : [r.count ? 'No student matches the search.' : 'No students are assigned to this section yet.']),
    ],
    generatedBy,
  });
  return { bytes, fileName: fileName(`class-list_${s.programCode}-${s.name}`, s.termLabel), section: s };
}

async function studentsPdf(termId, filters, generatedBy) {
  const r = await enrolledStudents(termId, filters, { all: true });
  const filterText = await describeFilters(r.filters);
  const rows = r.students.map((st, i) => ({
    shade: i % 2 === 1,
    cells: [i + 1, st.studentNumber || '—', `${st.lastName}, ${st.firstName}${st.middleName ? ` ${st.middleName}` : ''}`,
      st.programCode, SHORT_YEAR[st.yearLevel] || `Year ${st.yearLevel}`, st.section || 'Waiting'],
  }));
  const bytes = await buildTablePdf({
    title: 'Enrolled students',
    subtitle: `${r.term.label}${filterText ? ` · ${filterText}` : ''} · ${r.total} student${r.total === 1 ? '' : 's'}, A–Z`,
    columns: [
      { label: 'No.', width: 30, align: 'right' },
      { label: 'Student no.', width: 76 },
      { label: 'Name', width: 196 },
      { label: 'Program', width: 64 },
      { label: 'Year', width: 58 },
      { label: 'Section', width: 92 },
    ],
    rows,
    notes: [
      'Enrollees are students whose application was approved for this term.',
      '"Waiting" = approved, not yet seated in a section. "Irregular" = enrolled in classes they chose.',
      ...(rows.length ? [] : ['No student matches these filters.']),
    ],
    generatedBy,
  });
  return { bytes, fileName: fileName('enrolled-students', r.term.label), term: r.term };
}

module.exports = {
  readFilters,
  getOptions,
  enrolleesByDepartment,
  enrolleesByProgram,
  sectionClassList,
  enrolledStudents,
  departmentPdf,
  programPdf,
  sectionPdf,
  studentsPdf,
};