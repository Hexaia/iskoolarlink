// backend/middleware/csrf.js
// CSRF protection ("Cross-Site Request Forgery").
// The danger: a bad website could secretly make your browser send a
// request to IskoolarLink, and the browser would attach your login
// cookie automatically. To block this, every request that CHANGES
// something must also carry a secret token in the X-CSRF-Token header.
// Only our own pages can read that token, so forged requests fail.

const AppError = require('../utils/AppError');
const { generateToken, safeEqual } = require('../utils/security');

// Methods that only read data don't need the token.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Returns this session's CSRF token, creating one the first time. */
function getCsrfToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = generateToken();
  }
  return req.session.csrfToken;
}

/** Middleware: rejects POST/PUT/PATCH/DELETE without a valid token. */
function verifyCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const sent = req.get('x-csrf-token');
  const expected = req.session && req.session.csrfToken;

  if (!sent || !expected || !safeEqual(sent, expected)) {
    return next(
      new AppError(403, 'Your session has expired or the page is out of date. Please refresh and try again.')
    );
  }
  return next();
}

module.exports = { getCsrfToken, verifyCsrf };