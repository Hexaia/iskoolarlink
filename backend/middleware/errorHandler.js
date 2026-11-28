// backend/middleware/errorHandler.js
// Two pieces of middleware that go at the very END of app.js:
//   notFound      – answers requests for URLs that don't exist
//   errorHandler  – catches every error thrown anywhere in a route

const AppError = require('../utils/AppError');
const env = require('../config/env');

function notFound(req, res, next) {
  next(new AppError(404, `Not found: ${req.method} ${req.originalUrl}`));
}

// Express knows this is an error handler because it has 4 parameters.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  // Errors we created on purpose: safe to show their message.
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      ok: false,
      error: { message: err.message, details: err.details || undefined },
    });
  }

  // Invalid JSON sent by the browser.
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({
      ok: false,
      error: { message: 'The request body is not valid JSON.' },
    });
  }

    // An upload bigger than the server accepts at all.
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      error: { message: 'That file is too large.' },
    });
  }

  // Anything else is unexpected. Log the full details on the server only;
  // never send SQL errors or stack traces to the browser.
  console.error('[error]', new Date().toISOString(), req.method, req.originalUrl);
  console.error(err);

  return res.status(500).json({
    ok: false,
    error: {
      message: 'Something went wrong on our side. Please try again.',
      // In development only, include a short hint to help you debug.
      hint: env.isProduction ? undefined : err.code || err.message,
    },
  });
}

module.exports = { notFound, errorHandler };