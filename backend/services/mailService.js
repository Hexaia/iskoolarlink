// backend/services/mailService.js
// Sends emails (invitations, password resets, notifications).
//   MAIL_MODE=console -> the email is printed in the VS Code terminal
//   MAIL_MODE=smtp    -> the email is really sent with nodemailer
//   MAIL_MODE=both    -> always printed, AND really sent to real addresses.
//                        Test addresses (@example.edu/.com/.org) are only
//                        printed, and a failed send doesn't stop the app.
// The rest of the app just calls sendMail() and doesn't care which.

const env = require('../config/env');

let transporter = null; // created once, the first time it is needed

// Domains reserved for examples and testing: they never belong to real people.
const TEST_DOMAIN = /@(?:[a-z0-9-]+\.)*example\.(?:edu|com|org|net)$/i;
const isTestAddress = (address) => TEST_DOMAIN.test(String(address).trim());

function getTransporter() {
  if (!transporter) {
    // Loaded only when needed, so console mode works without SMTP setup.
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

/** Prints the email in the server terminal. `note` explains what happened to it. */
function printMail({ to, subject, text }, note) {
  const line = '='.repeat(70);
  console.log(`\n${line}`);
  console.log(`  EMAIL (${note})`);
  console.log(`  To:      ${to}`);
  console.log(`  From:    ${env.mail.from}`);
  console.log(`  Subject: ${subject}`);
  console.log(line);
  console.log(text);
  console.log(`${line}\n`);
}

function checkSmtpSettings() {
  if (!env.mail.smtpHost || !env.mail.smtpUser) {
    throw new Error(`MAIL_MODE is ${env.mail.mode} but SMTP_HOST / SMTP_USER are empty in .env`);
  }
}

/**
 * @param {object} mail  { to, subject, text, html }
 *   text - plain-text version (always required)
 *   html - formatted version (optional)
 * @returns {{ delivered: boolean, mode: string }}  delivered = really sent
 */
async function sendMail({ to, subject, text, html }) {
  const mode = env.mail.mode;

  if (mode === 'console') {
    printMail({ to, subject, text }, 'development mode - not really sent');
    return { delivered: false, mode };
  }

  if (mode === 'both') {
    if (isTestAddress(to)) {
      printMail({ to, subject, text }, 'test address - printed only, not sent');
      return { delivered: false, mode };
    }
    printMail({ to, subject, text }, 'also being sent by email');
    try {
      checkSmtpSettings();
      await getTransporter().sendMail({ from: env.mail.from, to, subject, text, html });
      return { delivered: true, mode };
    } catch (error) {
      // The email is already in the terminal, so the app carries on.
      console.error(`[mail] Could not send to ${to}: ${error.message}`);
      return { delivered: false, mode };
    }
  }

  // smtp: really send, and report an error if it fails.
  checkSmtpSettings();
  await getTransporter().sendMail({ from: env.mail.from, to, subject, text, html });
  return { delivered: true, mode };
}

module.exports = { sendMail, isTestAddress };