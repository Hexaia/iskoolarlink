// backend/app.js
// Builds the Express application: security headers, body parsing,
// sessions, CSRF protection, routes, and error handling. It does NOT
// start listening on a port; server.js does that.
const path = require('path');
const express = require('express');
const helmet = require('helmet');

const { sessionMiddleware } = require('./config/session');
const { verifyCsrf } = require('./middleware/csrf');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const adminInvitationRoutes = require('./routes/admin/invitations');
const adminUserRoutes = require('./routes/admin/users');
const adminDepartmentRoutes = require('./routes/admin/departments');
const adminSectionRoutes = require('./routes/admin/sections');
const adminCatalogRoutes = require('./routes/admin/catalog');
const adminScheduleRoutes = require('./routes/admin/schedule');
const studentApplicationRoutes = require('./routes/studentApplication');
const adminApplicationRoutes = require('./routes/admin/applications');
const adminDocumentRoutes = require('./routes/admin/documents');
const adminStudentRoutes = require('./routes/admin/students');
const adminSettingsRoutes = require('./routes/admin/settings');
const adminActivityRoutes = require('./routes/admin/activity');
const adminGradeRoutes = require('./routes/admin/grades');
const adminReportRoutes = require('./routes/admin/reports');
const agreementRoutes = require('./routes/agreements');
const adminAgreementRoutes = require('./routes/admin/agreements');
const adminRecordRoutes = require('./routes/admin/records');
const signupRoutes = require('./routes/signup');
const adminSignupRoutes = require('./routes/admin/signups');
const adminSubjectToolRoutes = require('./routes/admin/subjectTools');
const adminSectionToolRoutes = require('./routes/admin/sectionTools');
const adminSectionAssignRoutes = require('./routes/admin/sectionAssign');
const studentProfileRoutes = require('./routes/studentProfile');
const studentAcademicRoutes = require('./routes/studentAcademic');
const studentGradeRoutes = require('./routes/studentGrades');
const studentRegistrationRoutes = require('./routes/studentRegistration');
const accountRoutes = require('./routes/account');
const portalRoutes = require('./routes/portal');
const dashboardRoutes = require('./routes/dashboards');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();

// Don't advertise "X-Powered-By: Express" to the world.
app.disable('x-powered-by');


// Only when the app runs behind a tunnel or proxy (TRUST_PROXY=1 in .env):
// take each visitor's real address from the proxy, so the sign-in limit
// counts every visitor separately instead of all of them as one.
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

// Adds standard security headers to every response.
app.use(helmet());
// ---- Web pages, styles, scripts and images (the frontend folder) ----
// "/" shows frontend/index.html; "/pages/auth/sign-in.html" shows
// frontend/pages/auth/sign-in.html, and so on. These files are public;
// private DATA is only ever sent by the /api routes, which are guarded.
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// Lets routes read JSON sent by the browser (req.body). The size limit
// stops someone from sending a huge body to slow the server down.
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Login sessions (stored in the MariaDB `sessions` table).
app.use(sessionMiddleware);

// ---- API routes ----
app.use('/api/health', healthRoutes);

// Every API request that changes something must carry the CSRF token.
app.use('/api', verifyCsrf);

app.use('/api/auth', authRoutes);
app.use('/api/admin/invitations', adminInvitationRoutes);
app.use('/api/admin/users', adminUserRoutes);
app.use('/api/admin/departments', adminDepartmentRoutes);
app.use('/api/admin/sections', adminSectionRoutes);
app.use('/api/admin/catalog', adminCatalogRoutes);
app.use('/api/admin/schedule', adminScheduleRoutes);
app.use('/api/student/application', studentApplicationRoutes);
app.use('/api/admin/applications', adminApplicationRoutes);
app.use('/api/admin/documents', adminDocumentRoutes);
app.use('/api/admin/students', adminStudentRoutes);
app.use('/api/admin/settings', adminSettingsRoutes);
app.use('/api/admin/activity', adminActivityRoutes);
app.use('/api/admin/grades', adminGradeRoutes);
app.use('/api/admin/reports', adminReportRoutes);
app.use('/api/agreements', agreementRoutes);
app.use('/api/admin/agreements', adminAgreementRoutes);
app.use('/api/admin/records', adminRecordRoutes);
app.use('/api/signup', signupRoutes);
app.use('/api/admin/signups', adminSignupRoutes);
app.use('/api/admin/subject-tools', adminSubjectToolRoutes);
app.use('/api/admin/section-tools', adminSectionToolRoutes);
app.use('/api/admin/section-assign', adminSectionAssignRoutes);
app.use('/api/student/profile', studentProfileRoutes);
app.use('/api/student/academic', studentAcademicRoutes);
app.use('/api/student/grades', studentGradeRoutes);
app.use('/api/student/registration', studentRegistrationRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/portal', portalRoutes);
app.use('/api', dashboardRoutes);

// Unknown web PAGES get a friendly 404 page instead of JSON.
app.use((req, res, next) => {
  const wantsPage = req.method === 'GET' && !req.path.startsWith('/api') && req.path.endsWith('.html');
  if (wantsPage) return res.status(404).sendFile(path.join(__dirname, '..', 'frontend', '404.html'));
  return next();
});

// ---- Error handling: must stay LAST ----
app.use(notFound);
app.use(errorHandler);

module.exports = app;