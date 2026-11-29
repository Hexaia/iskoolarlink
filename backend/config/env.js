// backend/config/env.js
// Loads the settings from the .env file and checks that the required
// ones exist. Every other file reads settings from here, never from
// process.env directly, so a missing value is caught once, at startup.

const path = require('path');

// Read the .env file in the project root (one folder above "backend").
require('dotenv').config({
  path: path.join(__dirname, '..', '..', '.env'),
  quiet: true, // hide dotenv's own console tips
});

const REQUIRED = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'SESSION_SECRET'];

const missing = REQUIRED.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(
    `\n[config] Missing setting(s) in .env: ${missing.join(', ')}\n` +
      '[config] Copy .env.example to .env and fill in the values.\n'
  );
  process.exit(1);
}

// The session secret signs login cookies. A short or placeholder value
// would let someone forge a cookie, so refuse to start with one.
if (
  process.env.SESSION_SECRET.length < 32 ||
  process.env.SESSION_SECRET.startsWith('replace-with')
) {
  console.error(
    '\n[config] SESSION_SECRET in .env is missing or too short (min. 32 characters).\n' +
      "[config] Generate one with: node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"\n"
  );
  process.exit(1);
}

const port = Number(process.env.PORT) || 3000;
const mailMode = (process.env.MAIL_MODE || 'console').toLowerCase();

if (!['console', 'smtp', 'both'].includes(mailMode)) {
  console.error('\n[config] MAIL_MODE in .env must be "console", "smtp" or "both".\n');
  process.exit(1);
}

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port,
  // Used to build links inside emails (invitation, password reset).
  appBaseUrl: (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  db: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    name: process.env.DB_NAME,
    user: process.env.DB_USER,
    // An empty password is allowed (XAMPP's default root account), but
    // using the dedicated iskoolar_app user with a password is recommended.
    password: process.env.DB_PASSWORD || '',
    timezone: process.env.DB_TIMEZONE || '+08:00',
  },
  sessionSecret: process.env.SESSION_SECRET,
  mail: {
    mode: mailMode,
    from: process.env.MAIL_FROM || 'IskoolarLink <no-reply@example.edu>',
    smtpHost: process.env.SMTP_HOST || '',
    smtpPort: Number(process.env.SMTP_PORT) || 587,
    smtpUser: process.env.SMTP_USER || '',
    smtpPass: process.env.SMTP_PASS || '',
  },
};

module.exports = env;