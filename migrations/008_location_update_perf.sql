-- Drop unused R-tree spatial index on operator_current_locations if it still exists
-- (sp_dispatch_next sorts by ST_Distance_Sphere across AVAILABLE operators and never uses this index,
-- so maintaining it on every 2-3s location ping only adds InnoDB index write/latch overhead).
SET @drop_idx_sql := IF(
    EXISTS (
        SELECT 1
        FROM information_schema.statistics
        WHERE table_schema = DATABASE()
          AND table_name = 'operator_current_locations'
          AND index_name = 'sidx_op_loc_coordinates'
    ),
    'DROP INDEX sidx_op_loc_coordinates ON operator_current_locations',
    'SELECT 1'
);
PREPARE stmt FROM @drop_idx_sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

DELIMITER //

DROP PROCEDURE IF EXISTS sp_update_operator_location //

CREATE PROCEDURE sp_update_operator_location(
    IN p_operator_id BIGINT UNSIGNED,
    IN p_lat         DOUBLE,
    IN p_lng         DOUBLE
)
BEGIN
    DECLARE v_status    ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION');
    DECLARE v_now       DATETIME(3);
    DECLARE v_not_found TINYINT(1) DEFAULT 0;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_not_found = 1;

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

    SELECT duty_status
      INTO v_status
      FROM operators
     WHERE operator_id = p_operator_id;

    IF v_not_found = 1 OR v_status IS NULL THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Operator not found';
    END IF;

    SET v_now = CURRENT_TIMESTAMP(3);

    INSERT INTO operator_current_locations (operator_id, coordinates, updated_at)
        VALUES (
            p_operator_id,
            ST_SRID(POINT(p_lng, p_lat), 4326),
            v_now
        )
        ON DUPLICATE KEY UPDATE
            coordinates = ST_SRID(POINT(p_lng, p_lat), 4326),
            updated_at  = v_now;

    SELECT p_operator_id AS operator_id,
           v_status      AS duty_status,
           p_lat         AS latitude,
           p_lng         AS longitude,
           v_now         AS updated_at;
END //

DELIMITER ;
