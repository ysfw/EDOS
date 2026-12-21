CREATE OR REPLACE VIEW v_incident_response_metrics AS
SELECT
    i.incident_id,
    i.status,
    i.severity,
    i.created_at,
    a.assigned_at,
    a.arrived_at,
    a.resolved_at,
    TIMESTAMPDIFF(MICROSECOND, i.created_at, a.assigned_at) / 1000000.0 AS dispatch_latency_sec,
    TIMESTAMPDIFF(MICROSECOND, i.created_at, a.arrived_at) / 1000000.0 AS response_time_sec
FROM incidents i
LEFT JOIN assignments a
    ON a.incident_id = i.incident_id;

CREATE OR REPLACE VIEW v_admin_unit_utilization AS
SELECT
    COUNT(*) AS total_operators,
    COALESCE(SUM(duty_status = 'OFF_DUTY'), 0) AS off_duty_operators,
    COALESCE(SUM(duty_status = 'AVAILABLE'), 0) AS available_operators,
    COALESCE(SUM(duty_status = 'ON_MISSION'), 0) AS on_mission_operators,
    COALESCE(
        ROUND(
            100.0 * SUM(duty_status = 'ON_MISSION')
            / NULLIF(SUM(duty_status IN ('AVAILABLE', 'ON_MISSION')), 0),
            2
        ),
        0.0
    ) AS utilization_pct
FROM operators;

CREATE OR REPLACE VIEW v_admin_response_stats_1h AS
SELECT
    COUNT(*) AS total_incidents,
    COUNT(*) AS incidents_per_hour,
    ROUND(AVG(response_time_sec), 2) AS avg_response_time_sec,
    ROUND(MIN(response_time_sec), 2) AS min_response_time_sec,
    ROUND(MAX(response_time_sec), 2) AS max_response_time_sec,
    ROUND(AVG(dispatch_latency_sec), 2) AS avg_dispatch_latency_sec
FROM v_incident_response_metrics
WHERE created_at >= NOW(3) - INTERVAL 1 HOUR;
