CREATE DATABASE IF NOT EXISTS edos;
USE edos;

CREATE TABLE users (
    user_id       BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    full_name     VARCHAR(100) NOT NULL,
    email         VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          ENUM('CITIZEN', 'OPERATOR', 'ADMIN') NOT NULL,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE KEY uq_users_email (email),
    UNIQUE KEY uq_users_id_role (user_id, role)
) ENGINE=InnoDB;

CREATE TABLE citizens (
    citizen_id BIGINT UNSIGNED PRIMARY KEY,
    user_role  ENUM('CITIZEN', 'OPERATOR', 'ADMIN') NOT NULL DEFAULT 'CITIZEN',

    CONSTRAINT chk_citizens_role
        CHECK (user_role = 'CITIZEN'),
    CONSTRAINT fk_citizens_user_role
        FOREIGN KEY (citizen_id, user_role)
        REFERENCES users (user_id, role)
        ON DELETE RESTRICT
        ON UPDATE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE operators (
    operator_id BIGINT UNSIGNED PRIMARY KEY,
    user_role   ENUM('CITIZEN', 'OPERATOR', 'ADMIN') NOT NULL DEFAULT 'OPERATOR',
    duty_status ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION') NOT NULL DEFAULT 'OFF_DUTY',

    CONSTRAINT chk_operators_role
        CHECK (user_role = 'OPERATOR'),
    CONSTRAINT fk_operators_user_role
        FOREIGN KEY (operator_id, user_role)
        REFERENCES users (user_id, role)
        ON DELETE RESTRICT
        ON UPDATE RESTRICT,

    KEY idx_operators_duty_status (duty_status)
) ENGINE=InnoDB;

CREATE TABLE operator_current_locations (
    operator_id BIGINT UNSIGNED PRIMARY KEY,
    coordinates POINT NOT NULL SRID 4326,
    updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    CONSTRAINT fk_op_loc_operator
        FOREIGN KEY (operator_id)
        REFERENCES operators (operator_id)
        ON DELETE RESTRICT,

    SPATIAL INDEX sidx_op_loc_coordinates (coordinates)
) ENGINE=InnoDB;

CREATE TABLE incidents (
    incident_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    citizen_id  BIGINT UNSIGNED NOT NULL,
    location    POINT NOT NULL SRID 4326,
    severity    TINYINT UNSIGNED NOT NULL,
    description VARCHAR(500) NOT NULL,
    status      ENUM('PENDING', 'ASSIGNED', 'ARRIVED', 'RESOLVED') NOT NULL DEFAULT 'PENDING',
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    CONSTRAINT fk_incidents_citizen
        FOREIGN KEY (citizen_id)
        REFERENCES citizens (citizen_id)
        ON DELETE RESTRICT,
    CONSTRAINT chk_incidents_severity
        CHECK (severity BETWEEN 1 AND 5),

    KEY idx_incidents_status_created (status, created_at),
    KEY idx_incidents_citizen (citizen_id),
    SPATIAL INDEX sidx_incidents_location (location)
) ENGINE=InnoDB;

CREATE TABLE assignments (
    assignment_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    incident_id   BIGINT UNSIGNED NOT NULL,
    operator_id   BIGINT UNSIGNED NOT NULL,
    assigned_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    arrived_at    DATETIME(3) NULL,
    resolved_at   DATETIME(3) NULL,

    -- Hard DB invariant: at most 1 active assignment per operator
    active_operator_id BIGINT UNSIGNED GENERATED ALWAYS AS (
        CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END
    ) VIRTUAL,

    CONSTRAINT fk_assignments_incident
        FOREIGN KEY (incident_id)
        REFERENCES incidents (incident_id)
        ON DELETE RESTRICT,
    CONSTRAINT fk_assignments_operator
        FOREIGN KEY (operator_id)
        REFERENCES operators (operator_id)
        ON DELETE RESTRICT,
    CONSTRAINT chk_assignments_timeline CHECK (
        (arrived_at IS NULL OR arrived_at >= assigned_at) AND
        (resolved_at IS NULL OR (arrived_at IS NOT NULL AND resolved_at >= arrived_at))
    ),

    -- Hard DB invariant: strictly 1 assignment per incident (no reassignment)
    UNIQUE KEY uq_assignments_incident (incident_id),
    UNIQUE KEY uq_active_operator (active_operator_id),
    KEY idx_assignments_operator_history (operator_id, assigned_at)
) ENGINE=InnoDB;