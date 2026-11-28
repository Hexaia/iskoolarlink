// backend/scripts/test-students.js
// End-to-end test of Student Management, using the RUNNING server
// (npm run dev in another terminal). Run with:
//   node backend/scripts/test-students.js
// It adds one sample student (Bea Ramos, a made-up person), edits,
// archives and restores her, and checks the safety rules on Carlo.

const { ask, askHidden, rl, Browser, check, failureCount, addFailure, errorMessage } =
  require('./lib/testClient');

const SAMPLE = {
  firstName: 'Bea',
  middleName: 'Cruz',
  lastName: 'Ramos',
  email: 'bea.ramos@example.edu',
  birthDate: '2007-03-14',
  gender: 'Female',
  contactNumber: '+63 917 555 0199',
  homeAddress: '12 Sample Street, Silang, Cavite',
  emergencyName: 'Lorna Ramos',
  emergencyRelationship: 'Mother',
  emergencyNumber: '+63 917 555 0198',
  yearLevel: 1,
};

/** The editable fields of a profile, ready to send back with PATCH. */
function editable(s) {
  return {
    firstName: s.firstName, middleName: s.middleName, lastName: s.lastName, birthDate: s.birthDate,
    gender: s.gender, contactNumber: s.contactNumber, homeAddress: s.homeAddress,
    emergencyName: s.emergencyName, emergencyRelationship: s.emergencyRelationship,
    emergencyNumber: s.emergencyNumber, departmentId: s.departmentId, programId: s.programId,
    yearLevel: s.yearLevel,
  };
}

async function main() {
  console.log('\nIskoolarLink Student Management test');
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
  r = await stranger.call('GET', '/api/admin/students');
  check('Not signed in: student directory is blocked (401)', r.status === 401);

  // ---------------- options and directory ----------------
  r = await admin.call('GET', '/api/admin/students/options');
  check('Form options load', r.status === 200 && r.json.programs.length > 0 && r.json.departments.length > 0);
  const { programs, departments } = r.json;
  const program = programs[0];
  const otherDepartment = departments.find((d) => d.id !== program.departmentId);

  r = await admin.call('GET', '/api/admin/students');
  check('Directory loads', r.status === 200 && Array.isArray(r.json.students),
    r.json.stats && `${r.json.stats.total} active, ${r.json.stats.enrolled} enrolled, ${r.json.stats.archived} archived`);
  check('Directory never sends password hashes', !JSON.stringify(r.json).includes('password'));

  r = await admin.call('GET', '/api/admin/students?search=%25');
  check('Searching for "%" is treated as plain text', r.status === 200 && r.json.total === 0);

  r = await admin.call('GET', '/api/admin/students?status=enrolled');
  check('Filter by status = enrolled', r.status === 200 && r.json.students.every((s) => s.status === 'enrolled'),
    `${r.json.total} found`);

  r = await admin.call('GET', '/api/admin/students?status=graduated');
  check('Unknown status is rejected (400)', r.status === 400);

  // ---------------- add a new student ----------------
  if (otherDepartment) {
    r = await admin.call('POST', '/api/admin/students',
      { ...SAMPLE, departmentId: otherDepartment.id, programId: program.id });
    check('A program from another department is refused (400)', r.status === 400
      && r.json.error.details && r.json.error.details.programId, errorMessage(r));
  }

  r = await admin.call('POST', '/api/admin/students', { ...SAMPLE, birthDate: '' });
  check('Missing required fields are refused (400)', r.status === 400
    && r.json.error.details.birthDate && r.json.error.details.departmentId);

  r = await admin.call('POST', '/api/admin/students',
    { ...SAMPLE, departmentId: program.departmentId, programId: program.id });
  let sampleId;
  if (r.status === 409) {
    const found = await admin.call('GET', `/api/admin/students?search=${encodeURIComponent(SAMPLE.email)}`);
    let hit = found.json.students[0];
    if (!hit) {
      const archived = await admin.call('GET', `/api/admin/students?archived=1&search=${encodeURIComponent(SAMPLE.email)}`);
      hit = archived.json.students[0];
      if (hit) await admin.call('POST', `/api/admin/students/${hit.id}/restore`, { reason: 'Test run cleanup' });
    }
    sampleId = hit && hit.id;
    check('Sample student already exists from an earlier run', Boolean(sampleId));
  } else {
    check('Student record created with an invitation (201)', r.status === 201 && r.json.student.studentNumber,
      r.json.student ? `${r.json.student.studentNumber}` : errorMessage(r));
    sampleId = r.json.student && r.json.student.studentId;
    console.log('        (The invitation email was printed in the SERVER terminal.)');
  }
  if (!sampleId) return;

  r = await admin.call('GET', `/api/admin/students/${sampleId}`);
  const profile = r.json.student;
  check('Profile loads with the typed details', r.status === 200 && profile.email === SAMPLE.email
    && profile.programId === program.id && profile.birthDate === SAMPLE.birthDate,
  profile && `${profile.programCode}, account ${profile.accountStatus}`);
  check('Profile includes enrollment history and activity', Array.isArray(r.json.enrollmentHistory)
    && Array.isArray(r.json.activity));

  // ---------------- edit ----------------
  r = await admin.call('PATCH', `/api/admin/students/${sampleId}`, { ...editable(profile), contactNumber: '+63 917 555 0177' });
  check('Contact number updated', r.status === 200 && r.json.changed.includes('contactNumber'), errorMessage(r));

  r = await admin.call('PATCH', `/api/admin/students/${sampleId}`, { ...editable(profile), contactNumber: '+63 917 555 0177' });
  check('Saving with no changes changes nothing', r.status === 200 && r.json.changed.length === 0);

  r = await admin.call('PATCH', `/api/admin/students/${sampleId}`, { ...editable(profile), contactNumber: 'call me' });
  check('An invalid contact number is refused (400)', r.status === 400);

  await admin.call('PATCH', `/api/admin/students/${sampleId}`, editable(profile)); // put the number back

  // ---------------- archive / restore ----------------
  r = await admin.call('POST', `/api/admin/students/${sampleId}/archive`, { reason: 'no' });
  check('A reason that is too short is refused (400)', r.status === 400);

  r = await admin.call('POST', `/api/admin/students/${sampleId}/archive`, { reason: 'Student Management test run' });
  check('Record archived', r.status === 200 && r.json.isArchived === true, errorMessage(r));

  r = await admin.call('GET', `/api/admin/students?search=${encodeURIComponent(SAMPLE.email)}`);
  check('Archived record is hidden from the directory', r.status === 200 && r.json.total === 0);
  r = await admin.call('GET', `/api/admin/students?archived=1&search=${encodeURIComponent(SAMPLE.email)}`);
  check('Archived record appears in the archive', r.status === 200 && r.json.total === 1);

  r = await admin.call('PATCH', `/api/admin/students/${sampleId}`, editable(profile));
  check('An archived record cannot be edited (409)', r.status === 409, errorMessage(r));

  r = await admin.call('POST', `/api/admin/students/${sampleId}/restore`, { reason: 'Student Management test finished' });
  check('Record restored', r.status === 200 && r.json.isArchived === false,
    r.json.needsNewInvitation ? 'needs a new invitation link (shown in User Management)' : '');

  // ---------------- safety rules on an enrolled student ----------------
  console.log('\nNow the safety rules on an enrolled or approved student. Press Enter to use Carlo.');
  const search = (await ask('  Search for [carlo.santos@example.edu]: ')) || 'carlo.santos@example.edu';
  r = await admin.call('GET', `/api/admin/students?search=${encodeURIComponent(search)}`);
  const carlo = r.json.students && r.json.students[0];
  check('Student found', Boolean(carlo), carlo && `status ${carlo.status}`);
  if (carlo) {
    r = await admin.call('GET', `/api/admin/students/${carlo.id}`);
    const c = r.json.student;
    check('Academic details are locked', r.json.academicLocked === true, (r.json.blockers || [])[0]);

    r = await admin.call('PATCH', `/api/admin/students/${carlo.id}`,
      { ...editable(c), yearLevel: c.yearLevel === 4 ? 3 : (c.yearLevel || 0) + 1 });
    check('Year level cannot change while enrolled or in review (409)', r.status === 409, errorMessage(r));

    r = await admin.call('POST', `/api/admin/students/${carlo.id}/archive`, { reason: 'Testing the safety rule' });
    check('An enrolled student cannot be archived (409)', r.status === 409, errorMessage(r));
  }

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
    console.log(failures === 0 ? '\nAll Student Management checks passed.\n' : `\n${failures} check(s) failed.\n`);
    rl.close();
    process.exitCode = failures ? 1 : 0;
  });