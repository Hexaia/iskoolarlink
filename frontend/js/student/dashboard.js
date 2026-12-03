// frontend/js/student/dashboard.js
// Student dashboard (S01): welcome, key facts, enrollment status and
// the five-step progress list, from GET /api/student/dashboard.

import { initPortal } from '/js/core/layout.js';
import { api } from '/js/core/api.js';
import { showDialog } from '/js/core/dialog.js';

const YEAR = ['', '1st year', '2nd year', '3rd year', '4th year', '5th year', '6th year'];

// What the status card says for each application status.
const STATUS_TEXT = {
  none: ['Not started', 'You have not started an enrollment application for this term yet.'],
  draft: ['Draft', 'Your application is saved but not submitted yet.'],
  pending: ['Pending', 'Your application was received. The registrar will review it soon.'],
  under_review: ['Under Review', 'Your application is with the registrar. You will be notified when there is an update.'],
  for_compliance: ['For Compliance', 'The registrar asked for corrections. Please check your application.'],
  approved: ['Approved', 'Your application was approved. Your section will be assigned next.'],
  enrolled: ['Enrolled', 'You are officially enrolled for this term.'],
  rejected: ['Rejected', 'Your application was not approved. See the registrar’s reason in your application.'],
};

const STEPS = [
  'Personal information',
  'Department and program selection',
  'Document submission',
  'Application review',
  'Enrollment approval',
];

/**
 * Works out each step's state from the application:
 *   done | current | upcoming | blocked
 */
function stepStates(application, enrollment) {
  if (!application) return STEPS.map((_, i) => (i === 0 ? 'current' : 'upcoming'));
  switch (application.status) {
    case 'draft':
      return STEPS.map((_, i) => (i + 1 < application.currentStep ? 'done' : i + 1 === application.currentStep ? 'current' : 'upcoming'));
    case 'pending':
    case 'under_review':
    case 'for_compliance':
      return ['done', 'done', 'done', 'current', 'upcoming'];
    case 'approved':
      return ['done', 'done', 'done', 'done', enrollment && enrollment.status === 'enrolled' ? 'done' : 'current'];
    case 'rejected':
      return ['done', 'done', 'done', 'blocked', 'upcoming'];
    default:
      return STEPS.map(() => 'upcoming');
  }
}

function renderProgress(application, enrollment) {
  const states = stepStates(application, enrollment);
  const list = document.getElementById('progress-steps');
  list.replaceChildren();

  states.forEach((state, i) => {
    const li = document.createElement('li');
    li.className = `is-${state}`;
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = state === 'done' ? '✓' : String(i + 1).padStart(2, '0');
    const label = document.createElement('span');
    const suffix = { current: ' · In progress', upcoming: i === states.indexOf('upcoming') ? ' · Up next' : '', blocked: ' · Not approved', done: '' }[state];
    label.textContent = STEPS[i] + suffix;
    li.append(mark, label);
    li.setAttribute('aria-label', `${STEPS[i]}: ${state === 'done' ? 'completed' : state}`);
    list.append(li);
  });

  const done = states.filter((s) => s === 'done').length;
  document.getElementById('progress-summary').textContent =
    done === 0
      ? 'You have not started yet. Your first step is your personal information.'
      : `You’ve completed ${done} of ${STEPS.length} steps.`;
}

async function main() {
  const context = await initPortal({ role: 'student', active: 'dashboard' });

  try {
    const { term, student, application, enrollment } = await api.get('/api/student/dashboard');

    document.getElementById('welcome').textContent = `Welcome back, ${student.firstName}.`;
    document.getElementById('banner-term').textContent = term ? term.label.replace(' · ', ' / ') : 'No current term';
    document.getElementById('fact-number').textContent = student.studentNumber || context.user.studentNumber
      || 'Given when your enrollment is approved';
    document.getElementById('fact-program').textContent = student.programName
      ? `${student.departmentCode} · ${student.programName}`
      : 'Program not selected yet';
    document.getElementById('fact-year').textContent = YEAR[student.yearLevel] || '';

    const statusKey = enrollment && enrollment.status === 'enrolled' ? 'enrolled' : application ? application.status : 'none';
    const [label, message] = STATUS_TEXT[statusKey] || STATUS_TEXT.none;
    const statusText = document.getElementById('status-text');
    statusText.textContent = label;
    statusText.dataset.status = statusKey;
    document.getElementById('status-message').textContent = message;
    document.getElementById('status-action').textContent = application ? 'View application' : 'Apply for enrollment';

    renderProgress(application, enrollment);
  } catch (error) {
    await showDialog({ title: 'Your dashboard could not load.', message: error.message });
  }
}

main();