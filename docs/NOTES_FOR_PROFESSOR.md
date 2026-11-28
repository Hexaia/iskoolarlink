# IskoolarLink – Notes for the Professor

**Project:** IskoolarLink – Student Information and Enrollment System
**Campus design:** Cavite State University – Silang Campus
**Prepared by:** Barrientos, Elediros, Fernandez, Gonzales, and Talde
**Date:** December 4, 2026

Setup steps are in `README.md`; screens and tasks for each role are in `docs/USER_GUIDE.md`.

---

## 1. Scope

| Area                     | What it does                                                                 |
|--------------------------|------------------------------------------------------------------------------|
| Accounts                 | Invitation-only accounts, sign-in, password reset, password change           |
| Enrollment               | 5-step online application with saved progress and a reference number        |
| Documents                | Upload of requirements, registrar verification with checks and remarks       |
| Application review       | Approve, return For Compliance (with notes), or reject (with reason)         |
| Academic setup           | Departments, programs, subjects, rooms, sections, class schedules            |
| Sectioning               | Assigning approved students to sections with capacity checks                 |
| Grades                   | Draft → release workflow, CvSU transmutation, corrections with reasons       |
| Student records          | Directory, profile, archive/restore, enrollment history                      |
| Student self-service     | Profile and photo, documents, schedule, grades with GWA, registration PDF    |
| Notifications            | In-app notifications and email, with on/off settings                         |
| Reports                  | Enrollees per department (ranked) and per program, section class lists — all downloadable as PDF |

Attendance was considered and dropped from the final scope.

## 2. Architecture

```
Browser (HTML + CSS + vanilla JS modules)
        │  fetch() with JSON, session cookie, CSRF token
        ▼
Express 5  ─ routes → controllers → services ─▶ MariaDB (mysql2, parameterized SQL)
        │                                      ▲
        └─ middleware: helmet, sessions, CSRF, │ sessions stored in the database
           sign-in and role checks, validation,│
           rate limiting, error handler        │
```

- **Routes** map URLs to controllers and attach validation and role checks.
- **Controllers** read the request and send JSON. They contain no SQL.
- **Services** hold the business rules and all SQL. Steps that must succeed together run in one
  **database transaction**, and emails are only sent **after** the transaction commits.
- Errors use one format (`AppError`), so every page shows a clear, consistent message.
- No frontend framework was used, as required. The pages follow the Figma design.

## 3. Key design decisions

1. **Exactly two roles.** Administrator and Student. Every API route checks the role on the server.
   Hiding a button on the page is never the only protection.
2. **Invitation-only accounts.** There is no public sign-up. Administrators add students (and other
   administrators); the person sets their own password through a one-time link.
3. **Application statuses.** Pending → Under Review → Approved / For Compliance / Rejected.
   An application can only be approved when every required document is verified. For Compliance
   returns it to the student, who must correct and **resubmit**.
4. **CvSU grading.** Percentages are converted using the CvSU transmutation table stored in the
   database (e.g. 96.65 → 1.25).
   - 4.00 and INC mean *Incomplete*; DRP means *Dropped*.
   - These three are left out of the GWA, while 5.00 (Failed) counts.
5. **Grade integrity.** Grades are drafts until released, and a class can only be released when every
   student has a grade. A released grade can only be changed with a written reason. Every change is
   kept in a grade history, and a database trigger protects released grades.
6. **Schedule conflicts.** The server refuses a meeting that overlaps another class of the same
   section or another class in the same room.
7. **Audit trail.** Important actions (decisions, grade changes, account changes, downloads of the
   registration form) are written to an audit log with who did it and when.
8. **Reports from live data.** Reports are computed from the database when opened, so they are
   always current. The PDFs are built on the server with pdf-lib and include the university header,
   the term, page numbers, and who generated them and when.

## 4. Security measures

| Threat                         | Protection                                                                 |
|--------------------------------|----------------------------------------------------------------------------|
| Stolen passwords               | bcrypt hashing (cost 12); plain passwords are never stored or logged       |
| Weak passwords                 | Strength rules checked on the server                                       |
| Password guessing              | Sign-in and password change limited to 20 attempts per 15 minutes per IP   |
| Account discovery              | Sign-in and reset messages don't reveal whether an account exists          |
| Session theft                  | HttpOnly, SameSite cookie; sessions stored server-side; 30-minute idle timeout |
| Sessions after password change | Other sessions of that account are signed out                              |
| Cross-site request forgery     | CSRF token required on every request that changes data                     |
| SQL injection                  | Parameterized queries only; search text is escaped for LIKE                |
| Cross-site scripting           | User text is inserted with `textContent`, never as HTML; helmet security headers |
| Invitation/reset link abuse    | Random tokens stored only as hashes; one use; expiry                       |
| Malicious uploads              | File type checked by content (magic bytes), size limit, random stored names, files kept outside the public folder and served only to the owner or an admin |
| Students seeing others' data   | The student ID always comes from the session, never from the request       |
| Database account misuse        | The app uses a limited MariaDB user (`iskoolar_app`), not `root`           |
| Leaked secrets                 | Settings live in `.env`, which is never committed or shared                |

## 5. Testing

Automated test scripts in `backend/scripts/` run against the real server and database:

| Script                | Checks                                                               |
|-----------------------|----------------------------------------------------------------------|
| `test-db.js`          | Database connection and tables                                       |
| `test-auth.js`        | Sign-in, sign-out, wrong passwords, sessions                         |
| `test-invitation.js`  | Invitations: create, accept, expiry, reuse                           |
| `test-users.js`       | User Management actions                                              |
| `test-students.js`    | Student create, edit, locks, archive and restore                     |
| `test-settings.js`    | Academic calendar, notifications, institution settings, passwords    |
| `test-grades.js`      | Transmutation, drafts, release rules, corrections, GWA               |
| `test-security.js`    | Role access, CSRF, file access, static file leaks, injection, headers, cookies |

All scripts pass. A full manual walkthrough of both roles was also completed: from inviting a
student, through application, review, compliance and approval, to sectioning, grades and the
registration form.

## 6. Sample data and privacy

- `seed.sql` contains only reference data (departments, programs, terms, requirements, grade table)
  and **no personal information or accounts**.
- Test accounts use made-up `@example.edu` addresses.

## 7. Known limits and possible improvements

- Rate-limit counters are kept in memory, so they reset when the server restarts.
- Email uses the console in development; real sending needs SMTP settings.
- Possible next steps: payments and assessment of fees, an instructor role for grade encoding,
  data export to spreadsheets, and HTTPS deployment on a real server.