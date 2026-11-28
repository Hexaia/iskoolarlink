// backend/middleware/validate.js
// Runs a list of express-validator rules, then either lets the request
// continue or replies 400 with one message per invalid field, e.g.
//   { "identifier": "Email or Student ID is required." }
// The sign-in page shows these under the matching fields.

const { validationResult } = require('express-validator');
const AppError = require('../utils/AppError');

function validate(rules) {
  return [
    ...rules,
    (req, res, next) => {
      const result = validationResult(req);
      if (result.isEmpty()) return next();

      const fields = {};
      for (const error of result.array()) {
        // Keep only the first message for each field.
        if (!fields[error.path]) fields[error.path] = error.msg;
      }
      return next(new AppError(400, 'A few details are missing or invalid.', fields));
    },
  ];
}

module.exports = { validate };
