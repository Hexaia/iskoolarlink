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
class Browser {
  constructor() {
    this.cookie = '';
    this.csrfToken = '';
  }

  async call(method, path, bodyData) {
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