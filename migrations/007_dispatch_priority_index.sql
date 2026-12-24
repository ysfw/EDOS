-- Indexed dispatch priority.
-- priority = 10*severity + 10*minutes_waiting
--          = 10*(now in minutes) - 10*(created_at in minutes - severity)
-- "now" is the same for every row, so highest priority first is the same
-- as smallest (created_at - severity minutes) first. That value never changes.
SET @col_extra := (
    SELECT EXTRA
      FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'incidents'
       AND column_name = 'priority_key'
);

SET @has_idx := EXISTS (
    SELECT 1
      FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'incidents'
       AND index_name = 'idx_incidents_dispatch'
);

-- If priority_key was previously created as STORED, drop index + column so it can be recreated as VIRTUAL
SET @drop_stored_sql := IF(
    @col_extra LIKE '%STORED%',
    IF(
        @has_idx = 1,
        'ALTER TABLE incidents DROP INDEX idx_incidents_dispatch, DROP COLUMN priority_key',
        'ALTER TABLE incidents DROP COLUMN priority_key'
    ),
    'SELECT 1'
);
PREPARE stmt FROM @drop_stored_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @add_col_sql := IF(
    NOT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = DATABASE()
           AND table_name = 'incidents'
           AND column_name = 'priority_key'
    ),
    'ALTER TABLE incidents ADD COLUMN priority_key DATETIME(3) GENERATED ALWAYS AS (created_at - INTERVAL severity MINUTE) VIRTUAL, ALGORITHM=INPLACE',
    'SELECT 1'
);
PREPARE stmt FROM @add_col_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @add_idx_sql := IF(
    NOT EXISTS (
        SELECT 1
          FROM information_schema.statistics
         WHERE table_schema = DATABASE()
           AND table_name = 'incidents'
           AND index_name = 'idx_incidents_dispatch'
    ),
    'ALTER TABLE incidents ADD KEY idx_incidents_dispatch (status, priority_key, created_at)',
    'SELECT 1'
);
PREPARE stmt FROM @add_idx_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

DELIMITER //

DROP PROCEDURE IF EXISTS sp_dispatch_next //

CREATE PROCEDURE sp_dispatch_next()
BEGIN
    DECLARE v_cand_inc_id   BIGINT UNSIGNED;
    DECLARE v_incident_id   BIGINT UNSIGNED;
    DECLARE v_incident_loc  POINT;
    DECLARE v_cand_op_id    BIGINT UNSIGNED;
    DECLARE v_operator_id   BIGINT UNSIGNED;
    DECLARE v_distance_m    DOUBLE;
    DECLARE v_assignment_id BIGINT UNSIGNED;
    DECLARE v_attempts      INT DEFAULT 0;
    DECLARE v_offset        INT DEFAULT 0;
    DECLARE v_not_found     TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    dispatch_block: BEGIN
        -- Fast exit before opening a transaction if no work can be matched
        IF NOT EXISTS (SELECT 1 FROM incidents WHERE status = 'PENDING' LIMIT 1)
           OR NOT EXISTS (
               SELECT 1
                 FROM operators o
                 JOIN operator_current_locations l
                   ON l.operator_id = o.operator_id
                WHERE o.duty_status = 'AVAILABLE'
                LIMIT 1
           ) THEN
            LEAVE dispatch_block;
        END IF;

        -- Applies only to the next START TRANSACTION in this session
        SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
        START TRANSACTION;

        -- Step 1: Claim a high-priority PENDING incident (non-locking sort + single-row PK SKIP LOCKED)
        SET v_offset = 0;
        incident_loop: LOOP
            SET v_attempts = v_attempts + 1;
            IF v_attempts > 200 THEN
                ROLLBACK;
                LEAVE dispatch_block;
            END IF;

            SET v_cand_inc_id = NULL;
            SET v_not_found   = 0;

            SELECT incident_id
              INTO v_cand_inc_id
              FROM incidents
             WHERE status = 'PENDING'
             ORDER BY priority_key ASC,
                      created_at ASC,
                      incident_id ASC
             LIMIT v_offset, 1;

            IF v_not_found = 1 OR v_cand_inc_id IS NULL THEN
                IF v_offset > 0 THEN
                    SET v_offset = 0;
                    ITERATE incident_loop;
                END IF;
                ROLLBACK;
                LEAVE dispatch_block;
            END IF;

            SET v_incident_id  = NULL;
            SET v_incident_loc = NULL;
            SET v_not_found    = 0;

            SELECT incident_id, location
              INTO v_incident_id, v_incident_loc
              FROM incidents
             WHERE incident_id = v_cand_inc_id
               AND status = 'PENDING'
               FOR UPDATE SKIP LOCKED;

            IF v_not_found = 0 AND v_incident_id IS NOT NULL THEN
                LEAVE incident_loop;
            END IF;
            SET v_offset = v_offset + 1;
        END LOOP incident_loop;

        -- Step 2: Claim a nearest AVAILABLE operator (non-locking sort + single-row PK SKIP LOCKED)
        SET v_attempts = 0;
        SET v_offset   = 0;

        operator_loop: LOOP
            SET v_attempts = v_attempts + 1;
            IF v_attempts > 200 THEN
                ROLLBACK;
                LEAVE dispatch_block;
            END IF;

            SET v_cand_op_id = NULL;
            SET v_distance_m = NULL;
            SET v_not_found  = 0;

            SELECT o.operator_id,
                   ST_Distance_Sphere(l.coordinates, v_incident_loc) AS dist_m
              INTO v_cand_op_id, v_distance_m
              FROM operators o
              JOIN operator_current_locations l
                ON l.operator_id = o.operator_id
             WHERE o.duty_status = 'AVAILABLE'
             ORDER BY dist_m ASC,
                      o.operator_id ASC
             LIMIT v_offset, 1;

            IF v_not_found = 1 OR v_cand_op_id IS NULL THEN
                IF v_offset > 0 THEN
                    SET v_offset = 0;
                    ITERATE operator_loop;
                END IF;
                ROLLBACK;
                LEAVE dispatch_block;
            END IF;

            SET v_operator_id = NULL;
            SET v_not_found   = 0;

            SELECT operator_id
              INTO v_operator_id
              FROM operators
             WHERE operator_id = v_cand_op_id
               AND duty_status = 'AVAILABLE'
               FOR UPDATE SKIP LOCKED;

            IF v_not_found = 0 AND v_operator_id IS NOT NULL THEN
                LEAVE operator_loop;
            END IF;
            SET v_offset = v_offset + 1;
        END LOOP operator_loop;

        -- Step 3: Atomically create assignment and sync states
        INSERT INTO assignments (incident_id, operator_id, assigned_at)
        VALUES (v_incident_id, v_operator_id, CURRENT_TIMESTAMP(3));

        SET v_assignment_id = LAST_INSERT_ID();

        UPDATE incidents
           SET status = 'ASSIGNED'
         WHERE incident_id = v_incident_id;

        UPDATE operators
           SET duty_status = 'ON_MISSION'
         WHERE operator_id = v_operator_id;

        COMMIT;
    END dispatch_block;

    -- Always return a consistent result set (0 rows when nothing matched, 1 row when dispatched)
    SELECT a.assignment_id,
           a.incident_id,
           a.operator_id,
           a.assigned_at,
           i.severity,
           i.description,
           ST_Latitude(i.location)  AS incident_lat,
           ST_Longitude(i.location) AS incident_lng,
           ROUND(v_distance_m, 2)   AS dispatch_distance_m,
           i.citizen_id
      FROM assignments a
      JOIN incidents i
        ON i.incident_id = a.incident_id
     WHERE a.assignment_id = v_assignment_id;
END //

DELIMITER ;