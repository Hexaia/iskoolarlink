// backend/services/applicationService.js
// The student's enrollment application (E01–E06):
//   1 Personal information   2 Department & program   3 Academic details
//   4 Upload requirements    5 Review & submit
//
// Rules:
//   - one application per student per term (the current term)
//   - it can only be started or changed while enrollment is OPEN for the
//     term (Settings: status "open" and today inside the window)
//   - it can be edited while it is a "draft", or "for_compliance" when the
//     registrar asked for corrections; after submitting it is read-only
//   - submitting needs every step complete, every required file uploaded
//     (Transcript of Records too for transferees) and the confirmation box
//   - each student only ever sees and changes their OWN application: the
//     student id always comes from the session, never from the request
//   - a freshman's program is the one on their Notice of Admission: when
//     their record has an admitted program, step 2 is fixed to it (the
//     registrar can change it on the Students page if they shift)
//   - an incoming freshman (applicant with a control number) always
//     enrolls as a New Student in 1st year: step 3 is fixed too

const fs = require('fs');
const { pool, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { logAudit } = require('../utils/audit');
const { nextApplicationReference } = require('../utils/idGenerator');
const fileStorage = require('../utils/fileStorage');
const { getCurrentTerm } = require('./portalService');
const { getSettings } = require('./settingsService');
const { notify, emailAdminsNewApplication } = require('./notificationService');
const irregularService = require('./irregularService');

const EDITABLE = ['draft', 'for_compliance'];

/** Today's date in the Philippines as "YYYY-MM-DD". */
const manilaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });

/** Is enrollment open for this term right now? */
function windowState(term) {
  if (!term) return { open: false, message: 'There is no current academic term yet.' };
  const today = manilaToday();
  if (term.enrollmentStatus !== 'open') return { open: false, message: 'Enrollment is closed for this term.' };
  if (term.enrollmentOpens && today < term.enrollmentOpens) {
    return { open: false, message: `Enrollment opens on ${term.enrollmentOpens}.` };
  }
  if (term.enrollmentCloses && today > term.enrollmentCloses) {
    return { open: false, message: `Enrollment closed on ${term.enrollmentCloses}.` };
  }
  return { open: true, message: '' };
}

/** Which requirements must be uploaded for this student type. */
function isRequired(requirement, studentType) {
  if (requirement.rule === 'required') return true;
  if (requirement.rule === 'new_students') return studentType === 'new' || studentType === 'transferee';
  if (requirement.rule === 'freshman') return studentType === 'new';
  if (requirement.rule === 'transferee') return studentType === 'transferee';
  return false;
}

async function listRequirements(db = pool) {
  const [rows] = await db.query(
    `SELECT id, code, name, description, requirement_rule AS rule
       FROM document_requirements WHERE is_active = 1 ORDER BY sort_order, id`
  );
  return rows;
}

/** Current (latest) file per requirement for an application. */
async function listDocuments(applicationId, db = pool) {
  if (!applicationId) return [];
  const [rows] = await db.query(
    `SELECT d.id, d.requirement_id AS requirementId, d.original_name AS originalName, d.mime_type AS mimeType,
            d.size_bytes AS sizeBytes, d.status, d.uploaded_at AS uploadedAt,
            (SELECT r.remarks FROM document_reviews r WHERE r.document_id = d.id ORDER BY r.id DESC LIMIT 1) AS remarks
       FROM enrollment_documents d
      WHERE d.application_id = ? AND d.is_current = 1`,
    [applicationId]
  );
  return rows;
}

/**
 * The program a freshman was admitted to, or null when the student may
 * choose. Fixed only for applicants with a control number AND a program
 * on their record (sign-up approval, seed script, or set by the registrar).
 */
async function admittedProgram(db, studentId) {
  const [[row]] = await db.query(
    `SELECT s.department_id AS departmentId, s.program_id AS programId,
            p.code, p.name, p.is_active AS isActive, d.code AS departmentCode, d.name AS departmentName
       FROM students s
       JOIN programs p ON p.id = s.program_id
       JOIN departments d ON d.id = s.department_id
      WHERE s.id = ? AND s.classification = 'applicant' AND s.admission_number IS NOT NULL`,
    [studentId]
  );
  if (!row) return null;
  return { ...row, isActive: Number(row.isActive) === 1 };
}

/** Incoming freshman = applicant with a control number (always 1st year, New Student). */
async function isFreshman(db, studentId) {
  const [[row]] = await db.query(
    `SELECT id FROM students
      WHERE id = ? AND classification = 'applicant' AND admission_number IS NOT NULL`,
    [studentId]
  );
  return Boolean(row);
}

const CLOSED_ADMITTED = 'The program you were admitted to is not open for enrollment right now. Please contact the Registrar’s Office.';

/** The application of this student for the current term (or null). */
async function findApplication(db, studentId, termId, lock = false) {
  const [[app]] = await db.query(
    `SELECT a.id, a.status, a.current_step AS currentStep, a.reference_no AS referenceNo,
            a.submitted_at AS submittedAt, a.compliance_notes AS complianceNotes,
            a.decision_reason AS decisionReason
       FROM enrollment_applications a
      WHERE a.student_id = ? AND a.term_id = ? ${lock ? 'FOR UPDATE' : ''}`,
    [studentId, termId]
  );
  return app || null;
}

/** Everything the enrollment page needs, for the signed-in student. */
async function getMine(user) {
  const term = await getCurrentTerm();
  const window = windowState(term);

  const [[student]] = await pool.query(
    `SELECT first_name, middle_name, last_name, DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date, gender,
            contact_number, home_address, emergency_contact_name, emergency_contact_relationship,
            emergency_contact_number, department_id, program_id, year_level, student_type, is_irregular
       FROM students WHERE id = ?`,
    [user.studentId]
  );
  const application = term ? await findApplication(pool, user.studentId, term.id) : null;

  // The saved answers, or the student's record as a starting point.
  let source = student;
  let email = user.email;
  let confirmed = false;
  if (application) {
    const [[details]] = await pool.query(
      `SELECT first_name, middle_name, last_name, DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date, gender,
              contact_number, email, home_address, emergency_contact_name, emergency_contact_relationship,
              emergency_contact_number, department_id, program_id, year_level, student_type, confirmed_accurate
         FROM enrollment_application_details WHERE application_id = ?`,
      [application.id]
    );
    if (details) {
      source = details;
      email = details.email || email;
      confirmed = Number(details.confirmed_accurate) === 1;
    }
  }

  const [departments] = await pool.query('SELECT id, code, name FROM departments WHERE is_active = 1 ORDER BY id');
  const [programs] = await pool.query(
    'SELECT id, department_id AS departmentId, code, name FROM programs WHERE is_active = 1 ORDER BY id'
  );
  const requirements = await listRequirements();
  const documents = await listDocuments(application && application.id);
  const admitted = await admittedProgram(pool, user.studentId);
  const freshman = await isFreshman(pool, user.studentId);
  const { max_upload_size_mb: maxUploadMb = 10 } = await getSettings(['max_upload_size_mb']);

  // Irregular students choose their own classes (revision 7B).
  const irregular = Number(student.is_irregular) === 1;
  let classChoices = null;
  if (irregular) {
    const ids = await irregularService.choiceIds(pool, application && application.id);
    classChoices = term
      ? await irregularService.checkChoices(pool, ids, term.id)
      : { classes: [], totalUnits: 0, limit: null, problems: [] };
    // Once submitted, the registrar handles any problem (and approved classes hold their seats).
    if (application && !EDITABLE.includes(application.status)) classChoices.problems = [];
  }

  return {
    term,
    window,
    application,
    editable: window.open && (!application || EDITABLE.includes(application.status)),
    answers: {
      firstName: source.first_name || '',
      middleName: source.middle_name || '',
      lastName: source.last_name || '',
      birthDate: source.birth_date || '',
      gender: source.gender || '',
      contactNumber: source.contact_number || '',
      email: email || '',
      homeAddress: source.home_address || '',
      emergencyName: source.emergency_contact_name || '',
      emergencyRelationship: source.emergency_contact_relationship || '',
      emergencyNumber: source.emergency_contact_number || '',
      // An admitted freshman's program is fixed (step 2 shows it read-only).
      departmentId: admitted ? admitted.departmentId : source.department_id || null,
      programId: admitted ? admitted.programId : source.program_id || null,
      // Starts with the year level on the student's record (official record or last
      // enrollment) until the application saves its own; the student can change it.
      // An incoming freshman is always 1st year, New Student (step 3 is read-only).
      yearLevel: freshman ? 1 : source.year_level || student.year_level || null,
      studentType: freshman ? 'new' : source.student_type || null,
      confirmed,
    },
    departments: departments.map((d) => ({ ...d, programs: programs.filter((p) => p.departmentId === d.id) })),
    admittedProgram: admitted,
    freshman,
    requirements,
    documents,
    maxUploadMb,
    irregular,
    classChoices,
  };
}

/**
 * Loads the editable application for a change, creating the draft the
 * first time. Throws if enrollment is closed or the application is locked.
 */
async function openForEditing(conn, user) {
  const term = await getCurrentTerm();
  const window = windowState(term);
  if (!window.open) throw new AppError(409, window.message);

  let app = await findApplication(conn, user.studentId, term.id, true);
  if (!app) {
    const [result] = await conn.query(
      "INSERT INTO enrollment_applications (student_id, term_id, status, current_step) VALUES (?, ?, 'draft', 1)",
      [user.studentId, term.id]
    );
    await conn.query('INSERT INTO enrollment_application_details (application_id) VALUES (?)', [result.insertId]);
    await logAudit(
      {
        actorUserId: user.id, action: 'application.started', entityType: 'application', entityId: result.insertId,
        summary: `${user.displayName} started an enrollment application`,
      },
      conn
    );
    app = await findApplication(conn, user.studentId, term.id, true);
  }
  if (!EDITABLE.includes(app.status)) {
    throw new AppError(409, 'This application has been submitted and can no longer be changed.');
  }
  return { app, term };
}

/** Saves one step of the form. `data` was already checked by the route. */
async function saveStep(user, step, data) {
  return withTransaction(async (conn) => {
    const { app } = await openForEditing(conn, user);

    if (step === 1) {
      await conn.query(
        `UPDATE enrollment_application_details
            SET first_name = ?, middle_name = ?, last_name = ?, birth_date = ?, gender = ?,
                contact_number = ?, email = ?, home_address = ?, emergency_contact_name = ?,
                emergency_contact_relationship = ?, emergency_contact_number = ?, confirmed_accurate = 0
          WHERE application_id = ?`,
        [data.firstName, data.middleName || null, data.lastName, data.birthDate, data.gender,
          data.contactNumber, data.email, data.homeAddress, data.emergencyName,
          data.emergencyRelationship, data.emergencyNumber, app.id]
      );
    } else if (step === 2) {
      const admitted = await admittedProgram(conn, user.studentId);
      if (admitted) {
        if (Number(data.programId) !== admitted.programId || Number(data.departmentId) !== admitted.departmentId) {
          throw new AppError(400, `Freshmen enroll in the program on their Notice of Admission (${admitted.code}). To change programs, contact the Registrar’s Office.`, {
            programId: `Your program is ${admitted.code}, from your admission.`,
          });
        }
        if (!admitted.isActive) throw new AppError(409, CLOSED_ADMITTED);
      }
      const [[program]] = await conn.query(
        'SELECT id FROM programs WHERE id = ? AND department_id = ? AND is_active = 1',
        [data.programId, data.departmentId]
      );
      if (!program) {
        throw new AppError(400, 'Choose a program offered by the selected department.', {
          programId: 'Choose a program offered by the selected department.',
        });
      }
      await conn.query(
        `UPDATE enrollment_application_details
            SET department_id = ?, program_id = ?, confirmed_accurate = 0 WHERE application_id = ?`,
        [data.departmentId, data.programId, app.id]
      );
    } else if (step === 3) {
      if ((await isFreshman(conn, user.studentId)) && (Number(data.yearLevel) !== 1 || data.studentType !== 'new')) {
        throw new AppError(400, 'Incoming freshmen enroll as a New Student in 1st year.', {
          studentType: 'Freshmen enroll as a New Student.',
        });
      }
      await conn.query(
        `UPDATE enrollment_application_details
            SET year_level = ?, student_type = ?, confirmed_accurate = 0 WHERE application_id = ?`,
        [data.yearLevel, data.studentType, app.id]
      );
    }

    // Remember the furthest step reached (the documents step has no form).
    const reached = Math.min(5, Math.max(app.currentStep, step + 1));
    if (reached !== app.currentStep) {
      await conn.query('UPDATE enrollment_applications SET current_step = ? WHERE id = ?', [reached, app.id]);
    }
    return { applicationId: app.id, currentStep: reached };
  });
}

/**
 * Irregular students only: saves the chosen classes (replacing the old
 * choice). Every rule is checked here; a choice with problems is refused.
 */
async function saveClasses(user, classIds) {
  return withTransaction(async (conn) => {
    if (!(await irregularService.isIrregular(user.studentId, conn))) {
      throw new AppError(403, 'Only irregular students choose their own classes. Your classes come from your section.');
    }
    const { app, term } = await openForEditing(conn, user);
    const check = await irregularService.checkChoices(conn, classIds, term.id);
    if (!check.classes.length) throw new AppError(400, 'Choose at least one class.');
    if (check.problems.length) throw new AppError(409, check.problems.join(' '), { items: check.problems });

    await conn.query('DELETE FROM application_class_choices WHERE application_id = ?', [app.id]);
    for (const c of check.classes) {
      await conn.query('INSERT INTO application_class_choices (application_id, class_id) VALUES (?, ?)', [app.id, c.id]);
    }
    await conn.query('UPDATE enrollment_application_details SET confirmed_accurate = 0 WHERE application_id = ?', [app.id]);
    await logAudit(
      {
        actorUserId: user.id, action: 'application.classes_chosen', entityType: 'application', entityId: app.id,
        summary: `${user.displayName} chose ${check.classes.length} class${check.classes.length === 1 ? '' : 'es'} (${check.totalUnits} units)`,
      },
      conn
    );
    return check;
  });
}

/** Classes offered this term, for an irregular student's class picker. */
async function classOfferings(user, filters) {
  if (!(await irregularService.isIrregular(user.studentId))) {
    throw new AppError(403, 'Only irregular students choose their own classes.');
  }
  const term = await getCurrentTerm();
  if (!term) throw new AppError(409, 'There is no current academic term yet.');
  return irregularService.offerings(term.id, filters);
}

/** Uploads (or replaces) the file for one requirement. */
async function uploadDocument(user, requirementId, buffer, originalName) {
  const { max_upload_size_mb: maxMb = 10 } = await getSettings(['max_upload_size_mb']);
  if (!buffer || buffer.length === 0) throw new AppError(400, 'The file is empty.');
  if (buffer.length > maxMb * 1024 * 1024) throw new AppError(413, `The file is larger than ${maxMb} MB.`);
  // Enrollment requirements are PDF only (revision 5). The type comes from
  // the file's first bytes, so a photo renamed to ".pdf" is refused too.
  const type = fileStorage.detectType(buffer);
  if (!type || type.mime !== 'application/pdf') {
    throw new AppError(415, 'Only PDF files are accepted. If you have a photo of your document, save it as a PDF first (for example with your phone’s scanner app, or Print → Save as PDF).');
  }

  // Save the file first; if the database part fails, delete it again.
  const storedName = await fileStorage.saveFile(buffer, type.ext);
  try {
    return await withTransaction(async (conn) => {
      const { app } = await openForEditing(conn, user);
      const [[requirement]] = await conn.query(
        'SELECT id, name FROM document_requirements WHERE id = ? AND is_active = 1',
        [requirementId]
      );
      if (!requirement) throw new AppError(404, 'Requirement not found.');

      // A verified file stays: a correction request is the only reason to replace it.
      const [[existing]] = await conn.query(
        `SELECT id, status FROM enrollment_documents
          WHERE application_id = ? AND requirement_id = ? AND is_current = 1 FOR UPDATE`,
        [app.id, requirementId]
      );
      if (existing && existing.status === 'verified') {
        throw new AppError(409, `${requirement.name} was already verified by the registrar and does not need a new file.`);
      }
      if (existing) await conn.query('UPDATE enrollment_documents SET is_current = 0 WHERE id = ?', [existing.id]);

      const name = fileStorage.cleanOriginalName(originalName, type.ext);
      const [result] = await conn.query(
        `INSERT INTO enrollment_documents
           (application_id, student_id, requirement_id, original_name, stored_name, mime_type, size_bytes, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [app.id, user.studentId, requirementId, name, storedName, type.mime, buffer.length, user.id]
      );
      await logAudit(
        {
          actorUserId: user.id, action: existing ? 'document.replaced' : 'document.uploaded',
          entityType: 'application', entityId: app.id,
          summary: `${user.displayName} ${existing ? 'replaced' : 'uploaded'} ${requirement.name}`,
        },
        conn
      );
      return { id: result.insertId, originalName: name, sizeBytes: buffer.length, mimeType: type.mime };
    });
  } catch (error) {
    await fileStorage.removeFile(storedName);
    throw error;
  }
}

/** A student's own uploaded file, ready to stream back. */
async function getOwnDocument(user, documentId) {
  const [[doc]] = await pool.query(
    'SELECT stored_name, original_name, mime_type FROM enrollment_documents WHERE id = ? AND student_id = ?',
    [documentId, user.studentId]
  );
  // "Not found" for other students' files too, so ids reveal nothing.
  if (!doc) throw new AppError(404, 'File not found.');
  const fullPath = fileStorage.filePath(doc.stored_name);
  if (!fs.existsSync(fullPath)) throw new AppError(404, 'File not found.');
  return { fullPath, name: doc.original_name, mime: doc.mime_type };
}

/** What is still missing before the application can be submitted. */
function missingItems(details, requirements, documents) {
  const missing = [];
  const personal = ['first_name', 'last_name', 'birth_date', 'gender', 'contact_number', 'email', 'home_address',
    'emergency_contact_name', 'emergency_contact_relationship', 'emergency_contact_number'];
  if (personal.some((f) => !details[f])) missing.push('Personal information (step 1) is incomplete.');
  if (!details.department_id || !details.program_id) missing.push('Choose a department and program (step 2).');
  if (!details.year_level || !details.student_type) missing.push('Choose your year level and student type (step 3).');
  for (const r of requirements) {
    const doc = documents.find((d) => d.requirementId === r.id);
    if (isRequired(r, details.student_type) && !doc) missing.push(`Upload your ${r.name} (step 4).`);
    if (doc && doc.status === 'needs_resubmission') missing.push(`Upload a corrected ${r.name} (step 4).`);
  }
  return missing;
}

/** Submits (or re-submits after corrections) the application. */
async function submit(user, confirmed) {
  if (confirmed !== true) {
    throw new AppError(400, 'Please confirm that your information is complete and accurate.', {
      confirmed: 'Tick the box to confirm.',
    });
  }
  const result = await withTransaction(async (conn) => {
    const { app } = await openForEditing(conn, user);
    // An admitted freshman always applies for their admitted program
    // (this also corrects a draft saved before the program was fixed).
    const admitted = await admittedProgram(conn, user.studentId);
    if (admitted) {
      await conn.query(
        'UPDATE enrollment_application_details SET department_id = ?, program_id = ? WHERE application_id = ?',
        [admitted.departmentId, admitted.programId, app.id]
      );
    }
    // An incoming freshman is always 1st year, New Student.
    if (await isFreshman(conn, user.studentId)) {
      await conn.query(
        "UPDATE enrollment_application_details SET year_level = 1, student_type = 'new' WHERE application_id = ?",
        [app.id]
      );
    }
    const [[details]] = await conn.query('SELECT * FROM enrollment_application_details WHERE application_id = ?', [app.id]);

    // The selected program may have been closed since step 2.
    const [[program]] = await conn.query('SELECT id FROM programs WHERE id = ? AND is_active = 1', [details.program_id || 0]);
    const requirements = await listRequirements(conn);
    const documents = await listDocuments(app.id, conn);
    const missing = missingItems(details, requirements, documents);
    if (details.program_id && !program) {
      missing.push(admitted ? CLOSED_ADMITTED : 'Your selected program is no longer open. Choose another one (step 2).');
    }
    // Irregular students: at least one class, and the choice must still be valid.
    if (await irregularService.isIrregular(user.studentId, conn)) {
      const [[term]] = await conn.query('SELECT term_id FROM enrollment_applications WHERE id = ?', [app.id]);
      const ids = await irregularService.choiceIds(conn, app.id);
      if (!ids.length) missing.push('Choose your classes (step 3).');
      else {
        const check = await irregularService.checkChoices(conn, ids, term.term_id);
        for (const problem of check.problems) missing.push(`${problem} Change your classes (step 3).`);
      }
    }
    if (missing.length) throw new AppError(409, missing.join(' '), { items: missing });

    const firstTime = app.status === 'draft';
    const reference = app.referenceNo || (await nextApplicationReference(conn));
    await conn.query(
      `UPDATE enrollment_applications
          SET status = 'pending', reference_no = ?, submitted_at = IFNULL(submitted_at, NOW()), current_step = 5
        WHERE id = ?`,
      [reference, app.id]
    );
    await conn.query('UPDATE enrollment_application_details SET confirmed_accurate = 1 WHERE application_id = ?', [app.id]);
    await conn.query(
      `INSERT INTO application_status_history (application_id, from_status, to_status, remarks, changed_by)
       VALUES (?, ?, 'pending', ?, ?)`,
      [app.id, app.status, firstTime ? 'Submitted by the student' : 'Resubmitted after corrections', user.id]
    );
    await logAudit(
      {
        actorUserId: user.id, action: firstTime ? 'application.submitted' : 'application.resubmitted',
        entityType: 'application', entityId: app.id,
        summary: `${user.displayName} ${firstTime ? 'submitted' : 'resubmitted'} application ${reference}`,
      },
      conn
    );
    await notify(
      {
        userId: user.id,
        type: 'application_status',
        title: firstTime ? 'Application submitted' : 'Corrections submitted',
        body: `Your enrollment application ${reference} was received. The registrar will review it.`,
        linkUrl: '/pages/student/enrollment.html',
      },
      conn
    );
    return { referenceNo: reference, firstTime };
  });
  await emailAdminsNewApplication({
    referenceNo: result.referenceNo,
    studentName: user.displayName,
    resubmitted: !result.firstTime,
  });
  const [[row]] = await pool.query(
    'SELECT submitted_at AS submittedAt FROM enrollment_applications WHERE reference_no = ?',
    [result.referenceNo]
  );
  return { ...result, submittedAt: row.submittedAt };
}

module.exports = {
  getMine, saveStep, saveClasses, classOfferings, uploadDocument, getOwnDocument, submit, windowState, isRequired,
};