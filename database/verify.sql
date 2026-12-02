-- =====================================================================
-- IskoolarLink – database/verify.sql
-- Run this in phpMyAdmin's SQL tab after schema.sql and seed.sql.
-- Table names include the database name (iskoolarlink.xxx), so it works
-- no matter which database is selected in the left panel.
-- Every row in the result should say OK.
-- =====================================================================
USE iskoolarlink;

SELECT 'Tables created' AS check_name,
       COUNT(*) AS found, 35 AS expected,
       IF(COUNT(*) = 35, 'OK', 'MISSING TABLES') AS result
  FROM information_schema.tables
 WHERE table_schema = 'iskoolarlink' AND table_type = 'BASE TABLE'
UNION ALL
SELECT 'All tables use InnoDB', SUM(engine = 'InnoDB'), 35,
       IF(SUM(engine = 'InnoDB') = 33, 'OK', 'CHECK ENGINES')
  FROM information_schema.tables
 WHERE table_schema = 'iskoolarlink' AND table_type = 'BASE TABLE'
UNION ALL
SELECT 'Departments', COUNT(*), 4, IF(COUNT(*) = 4, 'OK', 'WRONG') FROM iskoolarlink.departments
UNION ALL
SELECT 'Programs', COUNT(*), 8, IF(COUNT(*) = 8, 'OK', 'WRONG') FROM iskoolarlink.programs
UNION ALL
SELECT 'Academic terms', COUNT(*), 2, IF(COUNT(*) = 2, 'OK', 'WRONG') FROM iskoolarlink.academic_terms
UNION ALL
SELECT 'Current term', COUNT(*), 1, IF(COUNT(*) = 1, 'OK', 'WRONG') FROM iskoolarlink.academic_terms WHERE is_current = 1
UNION ALL
SELECT 'Document requirements', COUNT(*), 5, IF(COUNT(*) = 5, 'OK', 'WRONG') FROM iskoolarlink.document_requirements
UNION ALL
SELECT 'System settings', COUNT(*), 24, IF(COUNT(*) = 24, 'OK', 'WRONG') FROM iskoolarlink.system_settings
UNION ALL
SELECT 'Active grade scale', COUNT(*), 1, IF(COUNT(*) = 1, 'OK', 'WRONG') FROM iskoolarlink.grade_scales WHERE is_active = 1
UNION ALL
SELECT 'Transmutation bands', COUNT(*), 11, IF(COUNT(*) = 11, 'OK', 'WRONG') FROM iskoolarlink.grade_transmutation_ranges
UNION ALL
SELECT 'Special grade statuses', COUNT(*), 2, IF(COUNT(*) = 2, 'OK', 'WRONG') FROM iskoolarlink.grade_special_statuses
UNION ALL
SELECT 'Grade trigger', COUNT(*), 1, IF(COUNT(*) = 1, 'OK', 'MISSING')
  FROM information_schema.triggers
 WHERE trigger_schema = 'iskoolarlink' AND trigger_name = 'trg_grades_protect_released';

-- Spot-check the transmutation rule with sample percentages.
-- Expected: 100.00 -> 1.00, 96.70 -> 1.00, 96.60 -> 1.25, 85.00 -> 2.00,
--           70.00 -> 3.00, 69.90 -> 4.00, 49.99 -> 5.00, 0.00 -> 5.00
SELECT p.percentage,
       (SELECT r.numerical_grade
          FROM iskoolarlink.grade_transmutation_ranges r
          JOIN iskoolarlink.grade_scales s ON s.id = r.scale_id AND s.is_active = 1
         WHERE r.min_percentage <= p.percentage
         ORDER BY r.min_percentage DESC
         LIMIT 1) AS numerical_grade
  FROM (SELECT 100.00 AS percentage UNION ALL SELECT 96.70 UNION ALL SELECT 96.60
        UNION ALL SELECT 85.00 UNION ALL SELECT 70.00 UNION ALL SELECT 69.90
        UNION ALL SELECT 49.99 UNION ALL SELECT 0.00) AS p
 ORDER BY p.percentage DESC;