// backend/scripts/test-grades.js
// End-to-end test of grade encoding, using the RUNNING server
// (npm run dev in another terminal). Run with:
//   node backend/scripts/test-grades.js
// It only saves DRAFT grades for one student and removes them again at
// the end. It never releases grades, because releasing cannot be undone.
// Needs one class with at least one student seated in its section.

const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } =
  require('./lib/testClient');

async function main() {
  console.log('\nIskoolarLink Grade encoding test');
  console.log('(server must be running in another terminal)\n');

  const admin = new Browser();
  await admin.start();
  const adminEmail = await ask('Administrator email: ');
  const adminPassword = await askHidden('Administrator password: ');
  let r = await admin.call('POST', '/api/auth/login', { identifier: adminEmail, password: adminPassword, portal: 'admin' });
  check('Administrator signed in', r.status === 200, errorMessage(r));
  if (r.status !== 200) return;

  const stranger = new Browser();
  await stranger.start();
  r = await stranger.call('GET', '/api/admin/grades/classes');
  check('Not signed in: grades are blocked (401)', r.status === 401);

  r = await admin.call('GET', '/api/admin/grades/classes');
  check('Class list loads', r.status === 200 && Array.isArray(r.json.classes),
    r.json.term ? `${r.json.term.label}: ${r.json.classes.length} class(es)` : 'no current term');
  // A class with a student who has no grade yet (or only a draft).
  const candidates = (r.json.classes || []).filter((c) => c.students > c.released);
  if (candidates.length === 0) {
    console.log('\n  No class has a student without a released grade.');
    console.log('  Assign a student to a section that has classes (Class and Section');
    console.log('  Management -> Assign students), then run this test again.');
    return;
  }

  let cls = null;
  let student = null;
  for (const c of candidates) {
    const detail = await admin.call('GET', `/api/admin/grades/classes/${c.id}`);
    const s = detail.json.students.find((x) => !x.gradeId);
    if (s) { cls = detail.json; student = s; break; }
  }
  if (!student) {
    console.log('\n  Every student already has a grade (draft or released). Nothing safe to test with.');
    return;
  }
  const classId = cls.class.id;
  console.log(`\n  Using ${cls.class.subjectCode} (${cls.class.sectionName}), student ${student.studentNumber}`);
  check('Class sheet includes the CvSU grades', cls.scale.grades.length === 11 && cls.scale.specials.length === 2);

  // Revision 10: the grade itself is sent (no percentage conversion).
  const save = (grade, specialStatus = '') => admin.call('PUT', `/api/admin/grades/classes/${classId}`,
    { entries: [{ enrollmentSubjectId: student.enrollmentSubjectId, grade, specialStatus }] });
  const current = async () => {
    const d = await admin.call('GET', `/api/admin/grades/classes/${classId}`);
    return d.json.students.find((x) => x.enrollmentSubjectId === student.enrollmentSubjectId);
  };

  // ---------------- direct grades (CvSU table) ----------------
  for (const [typed, expected] of [['1.00', 1.0], ['1.25', 1.25], ['1.5', 1.5], ['2.75', 2.75], ['3', 3.0], ['4.00', 4.0], ['5.00', 5.0]]) {
    r = await save(typed);
    const row = await current();
    check(`${typed} is saved as ${expected.toFixed(2)}`, r.status === 200 && row.numericalGrade === expected,
      r.status === 200 ? `got ${row.numericalGrade}` : errorMessage(r));
  }

  r = await save('1.30');
  check('A grade outside the table is refused (400)', r.status === 400, errorMessage(r));
  r = await save('3.50');
  check('3.50 is refused (not in the table)', r.status === 400, errorMessage(r));
  r = await save('90');
  check('A percentage is refused (400)', r.status === 400, errorMessage(r));
  r = await save('', 'XYZ');
  check('Unknown special status is refused (400)', r.status === 400);

  r = await save('', 'INC');
  let row = await current();
  check('INC is saved without a numerical grade', r.status === 200 && row.specialStatus === 'INC'
    && row.numericalGrade === null && row.remark === 'Incomplete');

  r = await save('2.00');
  row = await current();
  check('Draft changed back to 2.00 (Passed)', row.numericalGrade === 2 && row.remark === 'Passed'
    && row.releaseStatus === 'draft' && row.percentage === null);

  r = await admin.call('GET', `/api/admin/grades/${row.gradeId}/history`);
  check('Change history is kept for the draft', r.status === 200 && r.json.history.length >= 3,
    `${r.json.history ? r.json.history.length : 0} entries`);

  r = await admin.call('POST', `/api/admin/grades/${row.gradeId}/correct`, { grade: '1.75', reason: 'Testing a correction' });
  check('A draft cannot be "corrected" (409)', r.status === 409, errorMessage(r));

  // ---------------- release rules (nothing is released) ----------------
  r = await save('');
  row = await current();
  check('Clearing the box removes the draft', r.status === 200 && !row.gradeId);

  r = await admin.call('POST', `/api/admin/grades/classes/${classId}/release`);
  check('Release is refused while a student has no grade (409)', r.status === 409, errorMessage(r));

  await admin.call('POST', '/api/auth/logout');
}

main()
  .catch((e) => {
    console.error('\nCould not run the test:', e.cause ? e.cause.code : e.message);
    console.error('Is the server running in another terminal (npm run dev)?\n');
    addFailure();
  })
  .finally(() => {
    const failures = failureCount();
    console.log(failures === 0 ? '\nAll grade checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });