// backend/middleware/fieldRules.js
// Shared express-validator rules for fields used on many forms
// (revision 6). Each rule checks the value AND replaces it with the tidy
// version from utils/normalize.js, so the controllers save one style.
//
//   const { mobileRule, phoneRule } = require('../middleware/fieldRules');
//   validate([ mobileRule('contactNumber'), phoneRule('emergencyNumber') ])

const { body } = require('express-validator');
const { normalizePhone } = require('../utils/normalize');

/** A Philippine mobile number, saved as "+63 917 123 4567". */
const mobileRule = (field, message = 'Enter a mobile number, e.g. 0917 123 4567 or +63 917 123 4567.') =>
  body(field)
    .custom((value) => normalizePhone(value) !== null).withMessage(message)
    .customSanitizer((value) => normalizePhone(value));

/** A Philippine mobile or landline number (e.g. emergency contact). */
const phoneRule = (field, message = 'Enter a mobile or landline number, e.g. 0917 123 4567 or (046) 123 4567.') =>
  body(field)
    .custom((value) => normalizePhone(value, { landline: true }) !== null).withMessage(message)
    .customSanitizer((value) => normalizePhone(value, { landline: true }));

module.exports = { mobileRule, phoneRule };