-- Optional dev/demo migration: clears heavy seed data while preserving ADMIN accounts,
-- leaving 10 AVAILABLE operators in central Alexandria and 10 citizens for live map testing.

DELETE FROM assignments;
DELETE FROM incidents;
DELETE FROM operator_current_locations;
DELETE FROM operators;
DELETE FROM citizens;
DELETE FROM users WHERE role <> 'ADMIN';

-- Dev password for all demo accounts: Password123!
SET @demo_pw_hash = '$2b$10$7xh9O/eM3bPd4w4MOe7nO.rK32tqc1oWp7x1Cd3yPUZV/zax.DieG';

CALL sp_register_user('Youssef Mansour', 'citizen.0001@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Omar Ibrahim', 'citizen.0002@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Nour Farouk', 'citizen.0003@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Salma Hassan', 'citizen.0004@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Karim Soliman', 'citizen.0005@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Mariam Kamel', 'citizen.0006@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Ahmed Nassar', 'citizen.0007@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Hana Fawzy', 'citizen.0008@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Tarek Gaber', 'citizen.0009@edos.alex.eg', @demo_pw_hash, 'CITIZEN');
CALL sp_register_user('Farida Helmy', 'citizen.0010@edos.alex.eg', @demo_pw_hash, 'CITIZEN');

CALL sp_register_user('Mostafa El-Sayed', 'op.0001@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Ziad El-Masry', 'op.0002@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Hassan El-Shenawy', 'op.0003@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Khaled Morsi', 'op.0004@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Sherif Shaker', 'op.0005@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Laila Tawfik', 'op.0006@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Nadia Badawy', 'op.0007@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Amina Rostom', 'op.0008@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Dina El-Gamal', 'op.0009@edos.alex.eg', @demo_pw_hash, 'OPERATOR');
CALL sp_register_user('Rana Abdelrahman', 'op.0010@edos.alex.eg', @demo_pw_hash, 'OPERATOR');

-- Place all 10 demo operators on duty across central Alexandria
INSERT INTO operator_current_locations (operator_id, coordinates, updated_at)
SELECT u.user_id,
       ST_SRID(POINT(loc.lon, loc.lat), 4326),
       NOW(3)
FROM users u
JOIN (
    SELECT 'op.0001@edos.alex.eg' AS email, 31.199400 AS lat, 29.894400 AS lon UNION ALL
    SELECT 'op.0002@edos.alex.eg', 31.219700, 29.941700 UNION ALL
    SELECT 'op.0003@edos.alex.eg', 31.210500, 29.946500 UNION ALL
    SELECT 'op.0004@edos.alex.eg', 31.242200, 29.961700 UNION ALL
    SELECT 'op.0005@edos.alex.eg', 31.234700, 29.948900 UNION ALL
    SELECT 'op.0006@edos.alex.eg', 31.264700, 29.992200 UNION ALL
    SELECT 'op.0007@edos.alex.eg', 31.191700, 29.916700 UNION ALL
    SELECT 'op.0008@edos.alex.eg', 31.213300, 29.927800 UNION ALL
    SELECT 'op.0009@edos.alex.eg', 31.229200, 29.951100 UNION ALL
    SELECT 'op.0010@edos.alex.eg', 31.247800, 29.972200
) loc ON loc.email = u.email;

UPDATE operators
SET duty_status = 'AVAILABLE'
WHERE duty_status = 'OFF_DUTY';

-- Seed 10 PENDING incidents on real central Alexandria streets
INSERT INTO incidents (citizen_id, location, severity, description, status, created_at)
SELECT u.user_id,
       ST_SRID(POINT(inc.lon, inc.lat), 4326),
       inc.severity,
       inc.description,
       'PENDING',
       NOW(3) - INTERVAL inc.age_sec SECOND
FROM users u
JOIN (
    SELECT 'citizen.0001@edos.alex.eg' AS email, 31.200100 AS lat, 29.899500 AS lon, 5 AS severity, 'Multi-vehicle collision near Raml Station' AS description, 120 AS age_sec UNION ALL
    SELECT 'citizen.0002@edos.alex.eg', 31.203500, 29.912500, 4, 'Electrical transformer fire in Bab Sharq', 105 UNION ALL
    SELECT 'citizen.0003@edos.alex.eg', 31.210500, 29.936500, 3, 'Medical emergency on Camp Caesar main road', 90 UNION ALL
    SELECT 'citizen.0004@edos.alex.eg', 31.212500, 29.943500, 4, 'Gas leak reported in Ibrahimia', 75 UNION ALL
    SELECT 'citizen.0005@edos.alex.eg', 31.219000, 29.946500, 5, 'Building collapse risk near Sidi Gaber', 60 UNION ALL
    SELECT 'citizen.0006@edos.alex.eg', 31.210500, 29.956500, 2, 'Traffic signal outage in Smouha', 50 UNION ALL
    SELECT 'citizen.0007@edos.alex.eg', 31.225500, 29.958500, 3, 'Fallen tree blocking lane in Kafr Abdu', 40 UNION ALL
    SELECT 'citizen.0008@edos.alex.eg', 31.236000, 29.969000, 4, 'Roadside fire reported in Fleming', 30 UNION ALL
    SELECT 'citizen.0009@edos.alex.eg', 31.231000, 29.965000, 2, 'Minor fender bender in Bacchus', 20 UNION ALL
    SELECT 'citizen.0010@edos.alex.eg', 31.249500, 29.981500, 5, 'Cardiac arrest emergency near Victoria', 10
) inc ON inc.email = u.email;
