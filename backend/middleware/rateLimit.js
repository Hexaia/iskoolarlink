// backend/middleware/rateLimit.js
// Limits how often one computer (IP address) may call sensitive routes.
// This slows down anyone trying to guess passwords automatically.
// It works together with the per-account lock in authService
// (5 wrong passwords = account locked for 15 minutes).

const { rateLimit } = require('express-rate-limit');
const AppError = require('../utils/AppError');

// Sign-in: at most 20 attempts per 15 minutes from one computer.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res, next) =>
    next(new AppError(429, 'Too many sign-in attempts from this device. Please wait 15 minutes and try again.')),
});

// Emails (forgot password): at most 5 requests per hour from one computer,
// so the form can't be used to flood someone's inbox. Used in Step 3.6.
const emailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res, next) =>
    next(new AppError(429, 'Too many requests from this device. Please wait an hour and try again.')),
});

// Two-factor step: at most 10 wrong codes per 15 minutes from one
// computer, on top of the per-code limit. Correct codes don't count.
const twoFactorLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res, next) =>
    next(new AppError(429, 'Too many wrong codes from this device. Please wait 15 minutes and try again.')),
});

module.exports = { loginLimiter, emailLimiter, twoFactorLimiter };