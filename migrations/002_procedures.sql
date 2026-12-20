DELIMITER //

DROP PROCEDURE IF EXISTS sp_register_user //

CREATE PROCEDURE sp_register_user(
    IN p_full_name     VARCHAR(100),
    IN p_email         VARCHAR(255),
    IN p_password_hash VARCHAR(255),
    IN p_role          VARCHAR(20)
)
BEGIN
    DECLARE v_user_id BIGINT UNSIGNED;
    DECLARE v_name    VARCHAR(100);
    DECLARE v_email   VARCHAR(255);
    DECLARE v_role    VARCHAR(20);

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    -- Normalize inputs
    SET v_name  = TRIM(COALESCE(p_full_name, ''));
    SET v_email = LOWER(TRIM(COALESCE(p_email, '')));
    SET v_role  = UPPER(TRIM(COALESCE(p_role, '')));

    -- Validate before opening a transaction (no locks held on bad input)
    IF v_name = '' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'full_name cannot be empty';
    END IF;

    IF v_email = '' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'email cannot be empty';
    END IF;

    IF TRIM(COALESCE(p_password_hash, '')) = '' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'password_hash cannot be empty';
    END IF;

    IF v_role NOT IN ('CITIZEN', 'OPERATOR') THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'role must be CITIZEN or OPERATOR';
    END IF;

    START TRANSACTION;

    INSERT INTO users (full_name, email, password_hash, role)
    VALUES (v_name, v_email, p_password_hash, v_role);

    SET v_user_id = LAST_INSERT_ID();

    IF v_role = 'CITIZEN' THEN
        INSERT INTO citizens (citizen_id, user_role)
        VALUES (v_user_id, 'CITIZEN');
    ELSE
        INSERT INTO operators (operator_id, user_role, duty_status)
        VALUES (v_user_id, 'OPERATOR', 'OFF_DUTY');
    END IF;

    COMMIT;

    -- Return created user profile (excluding password_hash)
    SELECT user_id, full_name, email, role, created_at
      FROM users
     WHERE user_id = v_user_id;
END //

DELIMITER ;

DELIMITER //

DROP PROCEDURE IF EXISTS sp_go_on_duty //

CREATE PROCEDURE sp_go_on_duty(
    IN p_operator_id BIGINT UNSIGNED,
    IN p_lat         DOUBLE,
    IN p_lng         DOUBLE
)
BEGIN
    DECLARE v_status    ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION');
    DECLARE v_not_found TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    -- Validate coordinates before opening a transaction
    IF p_operator_id IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'operator_id cannot be null';
    END IF;

    IF p_lat IS NULL OR p_lat < -90.0 OR p_lat > 90.0 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'latitude must be between -90 and 90';
    END IF;

    IF p_lng IS NULL OR p_lng < -180.0 OR p_lng > 180.0 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'longitude must be between -180 and 180';
    END IF;

    START TRANSACTION;

    -- Lock the operator row to serialize against concurrent dispatch or off-duty calls
    SELECT duty_status
      INTO v_status
      FROM operators
     WHERE operator_id = p_operator_id
       FOR UPDATE;

    IF v_not_found = 1 OR v_status IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Operator not found';
    END IF;

    IF v_status = 'ON_MISSION' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot go on duty while currently ON_MISSION';
    END IF;

    -- Upsert initial GPS location: POINT(lng, lat) stores internal (X=lng, Y=lat),
    -- and ST_SRID(..., 4326) tags WGS-84 without swapping axes (matches ST_GeomFromText('POINT(lat lon)', 4326))
    INSERT INTO operator_current_locations (operator_id, coordinates, updated_at)
        VALUES (
            p_operator_id,
            ST_SRID(POINT(p_lng, p_lat), 4326),
            CURRENT_TIMESTAMP(3)
        )
        ON DUPLICATE KEY UPDATE
            coordinates = ST_SRID(POINT(p_lng, p_lat), 4326),
            updated_at  = CURRENT_TIMESTAMP(3);

    -- Idempotent: only write if transitioning from OFF_DUTY
    IF v_status = 'OFF_DUTY' THEN
        UPDATE operators
           SET duty_status = 'AVAILABLE'
         WHERE operator_id = p_operator_id;
    END IF;

    COMMIT;

    -- Return current operator state + location
    SELECT o.operator_id,
           o.duty_status,
           ST_Latitude(l.coordinates)  AS latitude,
           ST_Longitude(l.coordinates) AS longitude,
           l.updated_at
      FROM operators o
      JOIN operator_current_locations l
        ON l.operator_id = o.operator_id
     WHERE o.operator_id = p_operator_id;
END //


DROP PROCEDURE IF EXISTS sp_go_off_duty //

CREATE PROCEDURE sp_go_off_duty(
    IN p_operator_id BIGINT UNSIGNED
)
BEGIN
    DECLARE v_status    ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION');
    DECLARE v_updated_at DATETIME(3);
    DECLARE v_not_found TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    IF p_operator_id IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'operator_id cannot be null';
    END IF;

    START TRANSACTION;

    -- Lock the operator row so sp_dispatch_next cannot assign them mid-transition
    SELECT duty_status
      INTO v_status
      FROM operators
     WHERE operator_id = p_operator_id
       FOR UPDATE;

    IF v_not_found = 1 OR v_status IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Operator not found';
    END IF;

    IF v_status = 'ON_MISSION' THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot go off duty while currently ON_MISSION';
    END IF;

    -- Idempotent: only write if transitioning from AVAILABLE
    IF v_status = 'AVAILABLE' THEN
        UPDATE operators
           SET duty_status = 'OFF_DUTY'
         WHERE operator_id = p_operator_id;
    END IF;

    SET v_updated_at = CURRENT_TIMESTAMP(3);
    COMMIT;

    SELECT operator_id, duty_status, v_updated_at AS updated_at
      FROM operators
     WHERE operator_id = p_operator_id;
END //

DELIMITER ;

DELIMITER //

DROP PROCEDURE IF EXISTS sp_dispatch_next //

CREATE PROCEDURE sp_dispatch_next()
BEGIN
    DECLARE v_now           DATETIME(3);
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

            SET v_now         = CURRENT_TIMESTAMP(3);
            SET v_cand_inc_id = NULL;
            SET v_not_found   = 0;

            SELECT incident_id
              INTO v_cand_inc_id
              FROM incidents
             WHERE status = 'PENDING'
             ORDER BY (severity * 10.0)
                      + (TIMESTAMPDIFF(MICROSECOND, created_at, v_now) / 60000000.0) * 10.0 DESC,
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

DELIMITER //

DROP PROCEDURE IF EXISTS sp_mark_arrived //

CREATE PROCEDURE sp_mark_arrived(
    IN p_assignment_id BIGINT UNSIGNED,
    IN p_operator_id   BIGINT UNSIGNED
)
BEGIN
    DECLARE v_incident_id BIGINT UNSIGNED;
    DECLARE v_operator_id BIGINT UNSIGNED;
    DECLARE v_arrived_at  DATETIME(3);
    DECLARE v_resolved_at DATETIME(3);
    DECLARE v_not_found   TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    IF p_assignment_id IS NULL OR p_operator_id IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'assignment_id and operator_id cannot be null';
    END IF;

    START TRANSACTION;

    -- Lock the assignment row to serialize concurrent arrive/resolve requests
    SELECT incident_id, operator_id, arrived_at, resolved_at
      INTO v_incident_id, v_operator_id, v_arrived_at, v_resolved_at
      FROM assignments
     WHERE assignment_id = p_assignment_id
       FOR UPDATE;

    IF v_not_found = 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment not found';
    END IF;

    IF v_operator_id <> p_operator_id THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment does not belong to this operator';
    END IF;

    IF v_resolved_at IS NOT NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment is already resolved';
    END IF;

    IF v_arrived_at IS NOT NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment is already marked arrived';
    END IF;

    UPDATE assignments
       SET arrived_at = CURRENT_TIMESTAMP(3)
     WHERE assignment_id = p_assignment_id;

    UPDATE incidents
       SET status = 'ARRIVED'
     WHERE incident_id = v_incident_id;

    COMMIT;

    SELECT a.assignment_id,
           a.incident_id,
           a.operator_id,
           i.status AS incident_status,
           a.assigned_at,
           a.arrived_at,
           i.citizen_id,
           i.severity,
           ST_Latitude(i.location) AS incident_lat,
           ST_Longitude(i.location) AS incident_lng
      FROM assignments a
      JOIN incidents i
        ON i.incident_id = a.incident_id
     WHERE a.assignment_id = p_assignment_id;
END //


DROP PROCEDURE IF EXISTS sp_mark_resolved //

CREATE PROCEDURE sp_mark_resolved(
    IN p_assignment_id BIGINT UNSIGNED,
    IN p_operator_id   BIGINT UNSIGNED
)
BEGIN
    DECLARE v_incident_id BIGINT UNSIGNED;
    DECLARE v_operator_id BIGINT UNSIGNED;
    DECLARE v_arrived_at  DATETIME(3);
    DECLARE v_resolved_at DATETIME(3);
    DECLARE v_not_found   TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
        RESIGNAL;
    END;

    IF p_assignment_id IS NULL OR p_operator_id IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'assignment_id and operator_id cannot be null';
    END IF;

    START TRANSACTION;

    -- Lock the assignment row first to serialize against duplicate resolve calls
    SELECT incident_id, operator_id, arrived_at, resolved_at
      INTO v_incident_id, v_operator_id, v_arrived_at, v_resolved_at
      FROM assignments
     WHERE assignment_id = p_assignment_id
       FOR UPDATE;

    IF v_not_found = 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment not found';
    END IF;

    IF v_operator_id <> p_operator_id THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment does not belong to this operator';
    END IF;

    IF v_resolved_at IS NOT NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Assignment is already resolved';
    END IF;

    IF v_arrived_at IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot resolve assignment before marking arrived';
    END IF;

    -- Setting resolved_at automatically flips virtual active_operator_id to NULL
    UPDATE assignments
       SET resolved_at = CURRENT_TIMESTAMP(3)
     WHERE assignment_id = p_assignment_id;

    UPDATE incidents
       SET status = 'RESOLVED'
     WHERE incident_id = v_incident_id;

    UPDATE operators
       SET duty_status = 'AVAILABLE'
     WHERE operator_id = p_operator_id;

    COMMIT;

    SELECT a.assignment_id,
           a.incident_id,
           a.operator_id,
           i.status      AS incident_status,
           o.duty_status AS operator_status,
           a.assigned_at,
           a.arrived_at,
           a.resolved_at,
           i.citizen_id,
           i.severity,
           ST_Latitude(i.location) AS incident_lat,
           ST_Longitude(i.location) AS incident_lng
      FROM assignments a
      JOIN incidents i
        ON i.incident_id = a.incident_id
      JOIN operators o
        ON o.operator_id = a.operator_id
     WHERE a.assignment_id = p_assignment_id;
END //

DELIMITER ;
