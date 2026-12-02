// backend/scripts/lib/testClient.js
// Shared helpers for the terminal test scripts:
//   - questions in the terminal (with hidden password typing)
//   - a "browser" that keeps its own session cookie and CSRF token
//   - PASS / FAIL reporting

const readline = require('readline');
const env = require('../../config/env');

const BASE = `http://localhost:${env.port}`;

// ---------- terminal questions ----------
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl._writeToOutput = function writeToOutput(text) {
  if (!rl.stdoutMuted) rl.output.write(text);
};
const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));
function askHidden(q) {
  return new Promise((resolve) => {
    process.stdout.write(q);
    rl.stdoutMuted = true;
    rl.question('', (a) => {
      rl.stdoutMuted = false;
      process.stdout.write('\n');
      resolve(a);
    });
  });
}

// ---------- a pretend browser ----------
// Each Browser has its own cookie jar, so the test can be "the admin"
// and "the student" at the same time, like two separate browsers.
//
// Two-factor sign-in: when a test signs in with the right password, the
// server asks for the emailed code. call() then asks YOU to type that code
// (printed in the server terminal), so the old tests keep working.
// test-2fa.js turns this off (autoTwoFactor = false) to test it step by step.
class Browser {
  constructor({ autoTwoFactor = true } = {}) {
    this.cookie = '';
    this.csrfToken = '';
    this.autoTwoFactor = autoTwoFactor;
  }

  async call(method, path, bodyData) {
    const r = await this.request(method, path, bodyData);
    if (this.autoTwoFactor && method === 'POST' && path === '/api/auth/login'
        && r.status === 200 && r.json.twoFactorRequired) {
      return this.finishTwoFactor(bodyData.identifier, r.json.twoFactor || {});
    }
    return r;
  }

  /** Second sign-in step, typed by the person running the test. */
  async finishTwoFactor(who, info) {
    if (info.notice) {
      console.log(`        (2FA) ${info.notice}`);
      const wait = Number(info.resendInSeconds) || 0;
      if (wait > 120) {
        // Too many codes for this account right now: offer a recovery code.
        const recovery = await ask(`        Recovery code for ${who} (or press Enter to stop): `);
        if (!recovery) return { status: 429, json: { ok: false, error: { message: info.notice } } };
        return this.request('POST', '/api/auth/2fa/recovery', { code: recovery });
      }
      if (wait > 0) {
        console.log(`        Waiting ${wait} seconds, then asking for a new code...`);
        await new Promise((done) => setTimeout(done, (wait + 1) * 1000));
      }
      const resent = await this.request('POST', '/api/auth/2fa/resend', {});
      if (resent.status !== 200) return resent;
    }
    let r;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const code = await ask(`        Sign-in code for ${who} (see the server terminal): `);
      r = await this.request('POST', '/api/auth/2fa/verify', { code });
      if (r.status === 200) return r;
      console.log(`        ${errorMessage(r) || `Refused (${r.status})`}`);
      if (r.status !== 400) break; // expired, cancelled or signed out: stop
    }
    return r;
  }

  async request(method, path, bodyData) {
    const headers = { Accept: 'application/json' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (bodyData) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;

    const res = await fetch(BASE + path, {
      method,
      headers,
      body: bodyData ? JSON.stringify(bodyData) : undefined,
    });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      if (c.startsWith('iskoolarlink.sid=')) this.cookie = c.split(';')[0];
    }
    const json = await res.json().catch(() => ({}));
    if (json.csrfToken) this.csrfToken = json.csrfToken; // after sign-in a new one arrives
    return { status: res.status, json };
  }

  async start() {
    return this.call('GET', '/api/auth/csrf');
  }
}

// ---------- results ----------
let failures = 0;
function check(label, condition, info) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${label}${info ? `  (${info})` : ''}`);
  if (!condition) failures += 1;
}
const failureCount = () => failures;
const addFailure = () => { failures += 1; };

/** Pulls the 64-character token out of a pasted link (or a bare token). */
function extractToken(text) {
  const match = String(text).match(/[a-f0-9]{64}/);
  return match ? match[0] : '';
}

function errorMessage(r) {
  return r.json && r.json.error ? r.json.error.message : '';
}

module.exports = { ask, askHidden, rl, Browser, check, failureCount, addFailure, extractToken, errorMessage };