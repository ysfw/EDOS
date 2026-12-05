-- Migration 004: Pseudo-real seed data (Alexandria, Egypt)

SET @prev_cte_depth = @@SESSION.cte_max_recursion_depth;
SET SESSION cte_max_recursion_depth = 25000;

START TRANSACTION;

-- Sequence and lookup tables
DROP TEMPORARY TABLE IF EXISTS _seed_seq;
CREATE TEMPORARY TABLE _seed_seq (
    n INT UNSIGNED NOT NULL PRIMARY KEY
) ENGINE=InnoDB;

INSERT INTO _seed_seq (n)
WITH RECURSIVE seq AS (
    SELECT 1 AS n
    UNION ALL
    SELECT n + 1 FROM seq WHERE n < 20000
)
SELECT n FROM seq;

DROP TEMPORARY TABLE IF EXISTS _seed_districts;
CREATE TEMPORARY TABLE _seed_districts (
    id   INT UNSIGNED NOT NULL PRIMARY KEY,
    name VARCHAR(60) NOT NULL,
    lat  DECIMAL(9, 6) NOT NULL,
    lon  DECIMAL(9, 6) NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_districts (id, name, lat, lon) VALUES
(1,  'Mansheya',         31.199400, 29.894400),
(2,  'Sidi Gaber',       31.219700, 29.941700),
(3,  'Smouha',           31.210500, 29.946500),
(4,  'Gleem',            31.242200, 29.961700),
(5,  'Stanley',          31.234700, 29.948900),
(6,  'Miami',            31.264700, 29.992200),
(7,  'Montaza',          31.288600, 30.015800),
(8,  'Moharam Bek',      31.191700, 29.916700),
(9,  'Camp Caesar',      31.213300, 29.927800),
(10, 'Victoria',         31.253600, 30.004400),
(11, 'El Agami',         31.116700, 29.783300),
(12, 'El Mandara',       31.278500, 30.016900),
(13, 'Roushdy',          31.229200, 29.951100),
(14, 'Louran',           31.247800, 29.972200),
(15, 'Karmouz',          31.182500, 29.899200),
(16, 'Borg El Arab',     31.016700, 29.733300);

DROP TEMPORARY TABLE IF EXISTS _seed_first_names;
CREATE TEMPORARY TABLE _seed_first_names (
    id   INT UNSIGNED NOT NULL PRIMARY KEY,
    name VARCHAR(40) NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_first_names (id, name) VALUES
(1, 'Youssef'),  (2, 'Omar'),     (3, 'Nour'),     (4, 'Salma'),
(5, 'Karim'),    (6, 'Mariam'),   (7, 'Ahmed'),    (8, 'Selim'),
(9, 'Tarek'),    (10, 'Farida'),  (11, 'Mostafa'), (12, 'Laila'),
(13, 'Ziad'),    (14, 'Nadia'),   (15, 'Hassan'),  (16, 'Amina'),
(17, 'Khaled'),  (18, 'Dina'),    (19, 'Sherif'),  (20, 'Rana');

DROP TEMPORARY TABLE IF EXISTS _seed_last_names;
CREATE TEMPORARY TABLE _seed_last_names (
    id   INT UNSIGNED NOT NULL PRIMARY KEY,
    name VARCHAR(40) NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_last_names (id, name) VALUES
(1, 'El-Sayed'),   (2, 'Mansour'),    (3, 'Ibrahim'),    (4, 'Farouk'),
(5, 'Hassan'),     (6, 'Abdelrahman'),(7, 'El-Masry'),   (8, 'Soliman'),
(9, 'Kamel'),      (10, 'Nassar'),    (11, 'Fawzy'),     (12, 'El-Shenawy'),
(13, 'Gaber'),     (14, 'Morsi'),     (15, 'Helmy'),     (16, 'Shaker'),
(17, 'Tawfik'),    (18, 'Badawy'),    (19, 'Rostom'),    (20, 'El-Gamal');

DROP TEMPORARY TABLE IF EXISTS _seed_incident_templates;
CREATE TEMPORARY TABLE _seed_incident_templates (
    id       INT UNSIGNED NOT NULL PRIMARY KEY,
    severity TINYINT UNSIGNED NOT NULL,
    summary  VARCHAR(255) NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_incident_templates (id, severity, summary) VALUES
(1,  4, 'Multi-vehicle collision blocking main lane near Corniche'),
(2,  5, 'Cardiac arrest reported inside residential building; ambulance needed'),
(3,  3, 'Minor traffic accident with vehicle obstruction at intersection'),
(4,  5, 'Structure fire reported on upper floor with smoke visible'),
(5,  2, 'Downed streetlight pole partially obstructing side road'),
(6,  4, 'Suspected natural gas leak reported in commercial ground floor'),
(7,  3, 'Pedestrian struck by motorcycle; conscious and requesting medical aid'),
(8,  1, 'Water main leak causing minor street pooling'),
(9,  4, 'Electrical transformer sparking near residential block'),
(10, 2, 'Stalled delivery truck blocking tramway crossing'),
(11, 5, 'Building facade debris collapse reported; urgent rescue requested'),
(12, 3, 'Heatstroke / fainting incident at public transit stop');

-- Users (10 ADMIN, 300 OPERATOR, 2,000 CITIZEN) -- dev password: Password123!
SET @seed_pw_hash = '$2b$10$7xh9O/eM3bPd4w4MOe7nO.rK32tqc1oWp7x1Cd3yPUZV/zax.DieG';
INSERT INTO users (full_name, email, password_hash, role, created_at)
SELECT
    CONCAT(fn.name, ' ', ln.name),
    CONCAT('admin.', LPAD(s.n, 4, '0'), '@edos.alex.eg'),
    @seed_pw_hash,
    'ADMIN',
    TIMESTAMPADD(SECOND, -FLOOR(RAND(s.n) * 15552000), NOW(3))
FROM _seed_seq s
JOIN _seed_first_names fn ON fn.id = 1 + MOD(s.n - 1, 20)
JOIN _seed_last_names  ln ON ln.id = 1 + MOD(FLOOR((s.n - 1) / 3), 20)
WHERE s.n <= 10;

INSERT INTO users (full_name, email, password_hash, role, created_at)
SELECT
    CONCAT(fn.name, ' ', ln.name),
    CONCAT('op.', LPAD(s.n, 4, '0'), '@edos.alex.eg'),
    @seed_pw_hash,
    'OPERATOR',
    TIMESTAMPADD(SECOND, -FLOOR(RAND(1000 + s.n) * 15552000), NOW(3))
FROM _seed_seq s
JOIN _seed_first_names fn ON fn.id = 1 + MOD(s.n * 7, 20)
JOIN _seed_last_names  ln ON ln.id = 1 + MOD(s.n * 11, 20)
WHERE s.n <= 300;

INSERT INTO users (full_name, email, password_hash, role, created_at)
SELECT
    CONCAT(fn.name, ' ', ln.name),
    CONCAT('citizen.', LPAD(s.n, 4, '0'), '@edos.alex.eg'),
    @seed_pw_hash,
    'CITIZEN',
    TIMESTAMPADD(SECOND, -FLOOR(RAND(5000 + s.n) * 15552000), NOW(3))
FROM _seed_seq s
JOIN _seed_first_names fn ON fn.id = 1 + MOD(s.n * 3, 20)
JOIN _seed_last_names  ln ON ln.id = 1 + MOD(s.n * 13, 20)
WHERE s.n <= 2000;

-- Citizens & Operators
INSERT INTO citizens (citizen_id, user_role)
SELECT user_id, 'CITIZEN'
FROM users
WHERE role = 'CITIZEN'
  AND email LIKE 'citizen.%@edos.alex.eg';

DROP TEMPORARY TABLE IF EXISTS _seed_ops;
CREATE TEMPORARY TABLE _seed_ops (
    rn          INT UNSIGNED NOT NULL PRIMARY KEY,
    operator_id BIGINT UNSIGNED NOT NULL UNIQUE,
    duty_status ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION') NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_ops (rn, operator_id, duty_status)
SELECT
    rn,
    user_id,
    CASE
        WHEN rn <= 100 THEN 'ON_MISSION'
        WHEN rn <= 240 THEN 'AVAILABLE'
        ELSE 'OFF_DUTY'
    END
FROM (
    SELECT
        user_id,
        ROW_NUMBER() OVER (ORDER BY user_id) AS rn
    FROM users
    WHERE role = 'OPERATOR'
      AND email LIKE 'op.%@edos.alex.eg'
) ranked;

INSERT INTO operators (operator_id, user_role, duty_status)
SELECT operator_id, 'OPERATOR', duty_status
FROM _seed_ops;

-- Operator locations (SRID 4326, Alexandria)
INSERT INTO operator_current_locations (operator_id, coordinates, updated_at)
SELECT
    o.operator_id,
    ST_GeomFromText(
        CONCAT(
            'POINT(',
            ROUND(d.lat + ((RAND(o.rn * 17) - 0.5) * 0.024), 6),
            ' ',
            ROUND(d.lon + ((RAND(o.rn * 31) - 0.5) * 0.028), 6),
            ')'
        ),
        4326
    ),
    TIMESTAMPADD(SECOND, -FLOOR(RAND(o.rn * 43) * 1800), NOW(3))
FROM _seed_ops o
JOIN _seed_districts d ON d.id = 1 + MOD(o.rn - 1, 16);

-- Incidents (20,000)
DROP TEMPORARY TABLE IF EXISTS _seed_cits;
CREATE TEMPORARY TABLE _seed_cits (
    rn         INT UNSIGNED NOT NULL PRIMARY KEY,
    citizen_id BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB;

INSERT INTO _seed_cits (rn, citizen_id)
SELECT
    ROW_NUMBER() OVER (ORDER BY citizen_id) AS rn,
    citizen_id
FROM citizens;

SET @cit_count = (SELECT COUNT(*) FROM _seed_cits);
SET @base_incident_id = IFNULL((SELECT MAX(incident_id) FROM incidents), 0);

INSERT INTO incidents (citizen_id, location, severity, description, status, created_at)
SELECT
    c.citizen_id,
    ST_GeomFromText(
        CONCAT(
            'POINT(',
            ROUND(d.lat + ((RAND(s.n * 19) - 0.5) * 0.030), 6),
            ' ',
            ROUND(d.lon + ((RAND(s.n * 23) - 0.5) * 0.035), 6),
            ')'
        ),
        4326
    ),
    t.severity,
    CONCAT('[', d.name, '] ', t.summary, ' (Ref #', s.n, ')'),
    CASE
        WHEN s.n <= 300 THEN 'PENDING'
        WHEN s.n <= 350 THEN 'ASSIGNED'
        WHEN s.n <= 400 THEN 'ARRIVED'
        ELSE 'RESOLVED'
    END AS status,
    CASE
        -- Pending incidents are recent (last 2 hours)
        WHEN s.n <= 300 THEN TIMESTAMPADD(SECOND, -FLOOR(RAND(s.n * 29) * 7200) - 600, NOW(3))
        -- Active assigned/arrived incidents are >= 30 min old so assigned_at + arrived_at stay <= NOW(3)
        WHEN s.n <= 400 THEN TIMESTAMPADD(SECOND, -FLOOR(RAND(s.n * 29) * 7200) - 1800, NOW(3))
        -- Resolved incidents spread over the past 180 days (leaving >= 3 hours before NOW)
        ELSE TIMESTAMPADD(SECOND, -FLOOR(RAND(s.n * 29) * 15541200) - 10800, NOW(3))
    END AS created_at
FROM _seed_seq s
JOIN _seed_cits c               ON c.rn = 1 + MOD(s.n * 37, @cit_count)
JOIN _seed_districts d          ON d.id = 1 + MOD(s.n * 13, 16)
JOIN _seed_incident_templates t ON t.id = 1 + MOD(s.n * 7, 12);

-- Assignments (19,700): 1:1 active incidents -> ON_MISSION operators
INSERT INTO assignments (incident_id, operator_id, assigned_at, arrived_at, resolved_at)
SELECT
    i.incident_id,
    op.operator_id,
    i.assigned_at,
    CASE
        WHEN i.status = 'ASSIGNED' THEN NULL
        ELSE TIMESTAMPADD(SECOND, 180 + MOD(i.rn * 17, 1200), i.assigned_at)
    END AS arrived_at,
    CASE
        WHEN i.status IN ('ASSIGNED', 'ARRIVED') THEN NULL
        ELSE TIMESTAMPADD(
            SECOND,
            (180 + MOD(i.rn * 17, 1200)) + (600 + MOD(i.rn * 31, 4800)),
            i.assigned_at
        )
    END AS resolved_at
FROM (
    SELECT
        incident_id,
        status,
        TIMESTAMPADD(SECOND, 15 + MOD(incident_id * 11, 240), created_at) AS assigned_at,
        ROW_NUMBER() OVER (ORDER BY incident_id) AS rn,
        ROW_NUMBER() OVER (
            PARTITION BY CASE WHEN status IN ('ASSIGNED', 'ARRIVED') THEN 1 ELSE 0 END
            ORDER BY incident_id
        ) AS active_rn
    FROM incidents
    WHERE incident_id > @base_incident_id
      AND status <> 'PENDING'
) i
JOIN _seed_ops op
    ON op.rn = CASE
        WHEN i.status IN ('ASSIGNED', 'ARRIVED') THEN i.active_rn
        ELSE 1 + MOD(i.rn, 300)
    END;

COMMIT;

-- Cleanup temporary tables and restore session setting
DROP TEMPORARY TABLE IF EXISTS _seed_cits;
DROP TEMPORARY TABLE IF EXISTS _seed_ops;
DROP TEMPORARY TABLE IF EXISTS _seed_incident_templates;
DROP TEMPORARY TABLE IF EXISTS _seed_last_names;
DROP TEMPORARY TABLE IF EXISTS _seed_first_names;
DROP TEMPORARY TABLE IF EXISTS _seed_districts;
DROP TEMPORARY TABLE IF EXISTS _seed_seq;

SET SESSION cte_max_recursion_depth = @prev_cte_depth;
