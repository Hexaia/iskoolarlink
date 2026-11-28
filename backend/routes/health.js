// backend/routes/health.js
// GET /api/health – tells you if the server AND the database are working.
// Open http://localhost:3000/api/health in your browser to check.

const express = require('express');
const { pool } = require('../config/db');
const env = require('../config/env');

const router = express.Router();

router.get('/', async (req, res) => {
  const result = {
    ok: true,
    server: 'running',
    time: new Date().toISOString(),
    database: { connected: false },
  };

  try {
    const [[info]] = await pool.query(
      `SELECT VERSION() AS version,
              DATABASE() AS name,
              (SELECT COUNT(*) FROM information_schema.tables
                WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE') AS tables,
              (SELECT COUNT(*) FROM grade_transmutation_ranges) AS transmutation_bands,
              (SELECT CONCAT(academic_year, ' ', semester)
                 FROM academic_terms WHERE is_current = 1) AS current_term`
    );

    result.database = {
      connected: true,
      name: info.name,
      tables: Number(info.tables),
      transmutationBands: Number(info.transmutation_bands),
      currentTerm: info.current_term,
      // The exact server version is useful while developing, but it is
      // hidden in production so attackers learn less about the system.
      version: env.isProduction ? undefined : info.version,
    };
    res.json(result);
  } catch (error) {
    console.error('[health] Database check failed:', error.code || error.message);
    result.ok = false;
    result.database = {
      connected: false,
      reason: env.isProduction ? undefined : error.code || error.message,
    };
    // 503 = "Service Unavailable": the server is up but the database is not.
    res.status(503).json(result);
  }
});

module.exports = router;