// backend/utils/passwords.js
// Password hashing with bcrypt. Every part of the app that saves or
// checks a password uses these two functions, so the rules live in
// exactly one place.

const bcrypt = require('bcrypt');

// "Cost factor": how much work one hash takes. 12 takes roughly a
// quarter of a second - unnoticeable when signing in, but it makes
// guessing millions of passwords from a stolen database impractical.
const BCRYPT_ROUNDS = 12;

/** Returns a bcrypt hash like "$2b$12$..." (60 characters). */
function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

/** True if the typed password matches the stored hash. */
function verifyPassword(plainPassword, passwordHash) {
  if (!passwordHash) return Promise.resolve(false);
  return bcrypt.compare(plainPassword, passwordHash);
}

module.exports = { hashPassword, verifyPassword, BCRYPT_ROUNDS };