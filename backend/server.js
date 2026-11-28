// backend/server.js
// The starting point. Run with:  npm run dev   (or npm start)
// 1. Loads settings  2. Tests the database  3. Starts the web server.

const env = require('./config/env');
const app = require('./app');
const { pool, testConnection } = require('./config/db');

async function start() {
  console.log('\nIskoolarLink backend starting...');

  try {
    const info = await testConnection();
    console.log(`[database] Connected to "${info.database}" on MariaDB ${info.version}`);
  } catch (error) {
    // The server still starts so /api/health can report the problem,
    // but we print a clear hint about what to check.
    console.error(`[database] Could not connect: ${error.code || error.message}`);
    console.error('[database] Check that MySQL is started in the XAMPP Control Panel');
    console.error('[database] and that DB_USER / DB_PASSWORD / DB_NAME in .env are correct.');
  }

  const server = app.listen(env.port, () => {
    console.log(`[server] Running at http://localhost:${env.port}`);
    console.log(`[server] Health check: http://localhost:${env.port}/api/health`);
    console.log('[server] Press Ctrl + C to stop.\n');
  });

  // Close the server and database pool cleanly when you press Ctrl + C.
  const shutdown = async () => {
    console.log('\n[server] Shutting down...');
    server.close();
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();