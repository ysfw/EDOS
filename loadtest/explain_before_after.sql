-- Uses a temporary table only; your real data is not touched.
SET SESSION cte_max_recursion_depth = 20000;
DROP TEMPORARY TABLE IF EXISTS bench;
CREATE TEMPORARY TABLE bench (
    incident_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    severity    TINYINT UNSIGNED NOT NULL,
    status      VARCHAR(10) NOT NULL,
    created_at  DATETIME(3) NOT NULL,
    KEY idx_status_created (status, created_at)
);
INSERT INTO bench (severity, status, created_at)
WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n < 10000)
SELECT 1 + FLOOR(RAND(1)*5), 'PENDING',
       NOW(3) - INTERVAL FLOOR(RAND(2)*300000000) MICROSECOND FROM s;
ANALYZE TABLE bench;

SELECT 'BEFORE' AS run;
EXPLAIN ANALYZE SELECT incident_id FROM bench WHERE status='PENDING'
ORDER BY (severity*10.0) + (TIMESTAMPDIFF(MICROSECOND, created_at, NOW(3))/60000000.0)*10.0 DESC,
         created_at, incident_id
LIMIT 1;

ALTER TABLE bench
    ADD COLUMN priority_key DATETIME(3)
        GENERATED ALWAYS AS (created_at - INTERVAL severity MINUTE) STORED,
    ADD KEY idx_dispatch (status, priority_key, created_at);
ANALYZE TABLE bench;

SELECT 'AFTER' AS run;
EXPLAIN ANALYZE SELECT incident_id FROM bench WHERE status='PENDING'
ORDER BY priority_key, created_at, incident_id
LIMIT 1;
