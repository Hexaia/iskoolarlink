// backend/services/mailService.js
// Sends emails (invitations, password resets).
//   MAIL_MODE=console -> the email is printed in the VS Code terminal
//   MAIL_MODE=smtp    -> the email is really sent with nodemailer
// The rest of the app just calls sendMail() and doesn't care which.

const env = require('../config/env');

let transporter = null; // created once, the first time it is needed

function getTransporter() {
  if (!transporter) {
    // Loaded only in smtp mode, so console mode works without SMTP setup.
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: env.mail.smtpHost,
      port: env.mail.smtpPort,
      secure: env.mail.smtpPort === 465, // 465 = SSL; 587 = STARTTLS
      auth: { user: env.mail.smtpUser, pass: env.mail.smtpPass },
    });
  }
  return transporter;
}

/**
 * @param {object} mail  { to, subject, text, html }
 *   text - plain-text version (always required)
 *   html - formatted version (optional)
 */
async function sendMail({ to, subject, text, html }) {
  if (env.mail.mode === 'console') {
    const line = '='.repeat(70);
    console.log(`\n${line}`);
    console.log('  EMAIL (development mode - not really sent)');
    console.log(`  To:      ${to}`);
    console.log(`  From:    ${env.mail.from}`);
    console.log(`  Subject: ${subject}`);
    console.log(line);
    console.log(text);
    console.log(`${line}\n`);
    return { delivered: false, mode: 'console' };
  }

  if (!env.mail.smtpHost || !env.mail.smtpUser) {
    throw new Error('MAIL_MODE is smtp but SMTP_HOST / SMTP_USER are empty in .env');
  }
  await getTransporter().sendMail({ from: env.mail.from, to, subject, text, html });
  return { delivered: true, mode: 'smtp' };
}

module.exports = { sendMail };