// backend/config/session.js
// Sets up login sessions. A session is the server's memory of "this
// browser is signed in as user 7". The browser only holds a random
// session ID inside a cookie; the actual data lives in the MariaDB
// `sessions` table, so sign-ins survive a server restart.

const session = require('express-session');
const MySQLStoreFactory = require('express-mysql-session');
const env = require('./env');
const { pool } = require('./db');

const MySQLStore = MySQLStoreFactory(session);

// How long an anonymous or normal session lives without activity.
// After sign-in, auth code sets the real length from system_settings
// (30 minutes normally, 30 days with "Remember me").
const DEFAULT_IDLE_MS = 30 * 60 * 1000;

const store = new MySQLStore(
  {
    createDatabaseTable: false, // the table already exists (schema.sql)
    clearExpired: true, // delete expired sessions automatically...
    checkExpirationInterval: 15 * 60 * 1000, // ...every 15 minutes
    schema: {
      tableName: 'sessions',
      columnNames: { session_id: 'session_id', expires: 'expires', data: 'data' },
    },
  },
  pool // reuse our existing connection pool
);

const sessionMiddleware = session({
  name: 'iskoolarlink.sid', // cookie name (the default "connect.sid" reveals Express)
  secret: env.sessionSecret, // signs the cookie so it can't be forged
  store,
  resave: false, // don't re-save a session that didn't change
  saveUninitialized: false, // don't create sessions for visitors who do nothing
  rolling: true, // every request restarts the idle timer
  cookie: {
    httpOnly: true, // JavaScript in the page cannot read the cookie
    sameSite: 'lax', // the cookie isn't sent on cross-site form posts
    secure: env.isProduction, // HTTPS-only cookies in production
    maxAge: DEFAULT_IDLE_MS,
  },
});

module.exports = { sessionMiddleware, sessionStore: store, DEFAULT_IDLE_MS };