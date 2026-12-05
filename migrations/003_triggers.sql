DELIMITER //

-- 1. Enforce strictly forward incident lifecycle:
--    PENDING -> ASSIGNED -> ARRIVED -> RESOLVED
DROP TRIGGER IF EXISTS trg_incidents_status_guard //

CREATE TRIGGER trg_incidents_status_guard
BEFORE UPDATE ON incidents
FOR EACH ROW
BEGIN
    IF NEW.status <> OLD.status THEN
        IF NOT (
            (OLD.status = 'PENDING'  AND NEW.status = 'ASSIGNED') OR
            (OLD.status = 'ASSIGNED' AND NEW.status = 'ARRIVED')  OR
            (OLD.status = 'ARRIVED'  AND NEW.status = 'RESOLVED')
        ) THEN
            SIGNAL SQLSTATE '45000'
                SET MESSAGE_TEXT = 'Invalid incident status transition';
        END IF;
    END IF;
END //


-- 2. Enforce valid operator duty transitions:
--    Blocks direct OFF_DUTY <-> ON_MISSION jumps
DROP TRIGGER IF EXISTS trg_operators_duty_guard //

CREATE TRIGGER trg_operators_duty_guard
BEFORE UPDATE ON operators
FOR EACH ROW
BEGIN
    IF NEW.duty_status <> OLD.duty_status THEN
        IF NOT (
            (OLD.duty_status = 'OFF_DUTY'   AND NEW.duty_status = 'AVAILABLE')  OR
            (OLD.duty_status = 'AVAILABLE'  AND NEW.duty_status = 'OFF_DUTY')   OR
            (OLD.duty_status = 'AVAILABLE'  AND NEW.duty_status = 'ON_MISSION') OR
            (OLD.duty_status = 'ON_MISSION' AND NEW.duty_status = 'AVAILABLE')
        ) THEN
            SIGNAL SQLSTATE '45000'
                SET MESSAGE_TEXT = 'Invalid operator duty_status transition';
        END IF;
    END IF;
END //


-- 3. Protect assignment immutability once written:
--    Prevents reassigning/reopening or overwriting milestone timestamps
DROP TRIGGER IF EXISTS trg_assignments_immutable_guard //

CREATE TRIGGER trg_assignments_immutable_guard
BEFORE UPDATE ON assignments
FOR EACH ROW
BEGIN
    IF NEW.incident_id <> OLD.incident_id
       OR NEW.operator_id <> OLD.operator_id
       OR NEW.assigned_at <> OLD.assigned_at THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot modify incident_id, operator_id, or assigned_at on an assignment';
    END IF;

    IF OLD.arrived_at IS NOT NULL AND (NEW.arrived_at IS NULL OR NEW.arrived_at <> OLD.arrived_at) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot clear or modify arrived_at once set';
    END IF;

    IF OLD.resolved_at IS NOT NULL AND (NEW.resolved_at IS NULL OR NEW.resolved_at <> OLD.resolved_at) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Cannot clear or modify resolved_at once set';
    END IF;
END //

DELIMITER ;