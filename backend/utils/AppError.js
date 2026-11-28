// backend/utils/AppError.js
// An error with an HTTP status code and a safe message for the user.
// Example: throw new AppError(409, 'This section is already full.');
// The central error handler sends these messages to the browser.
// Any other (unexpected) error is hidden behind a generic message.

class AppError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.details = details; // optional, e.g. per-field validation messages
  }
}

module.exports = AppError;