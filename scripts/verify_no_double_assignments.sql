-- Concurrency proof verification query:
-- Confirms zero double-assigned incidents, zero operators holding multiple
-- active assignments, and zero state-sync mismatches across tables.

SELECT 'duplicate_incident_assignments' AS invariant_check,
       COUNT(*) AS violation_count
  FROM (
      SELECT incident_id
        FROM assignments
       GROUP BY incident_id
      HAVING COUNT(*) > 1
  ) dup_incidents

UNION ALL

SELECT 'double_assigned_active_operators' AS invariant_check,
       COUNT(*) AS violation_count
  FROM (
      SELECT operator_id
        FROM assignments
       WHERE resolved_at IS NULL
       GROUP BY operator_id
      HAVING COUNT(*) > 1
  ) dup_active_ops

UNION ALL

SELECT 'incident_status_mismatches' AS invariant_check,
       COUNT(*) AS violation_count
  FROM incidents i
  LEFT JOIN assignments a
    ON a.incident_id = i.incident_id
 WHERE (i.status = 'PENDING'  AND a.assignment_id IS NOT NULL)
    OR (i.status = 'ASSIGNED' AND (a.assignment_id IS NULL OR a.arrived_at IS NOT NULL OR a.resolved_at IS NOT NULL))
    OR (i.status = 'ARRIVED'  AND (a.assignment_id IS NULL OR a.arrived_at IS NULL OR a.resolved_at IS NOT NULL))
    OR (i.status = 'RESOLVED' AND (a.assignment_id IS NULL OR a.arrived_at IS NULL OR a.resolved_at IS NULL))

UNION ALL

SELECT 'operator_duty_status_mismatches' AS invariant_check,
       COUNT(*) AS violation_count
  FROM operators o
  LEFT JOIN assignments a
    ON a.operator_id = o.operator_id
   AND a.resolved_at IS NULL
 WHERE (o.duty_status = 'ON_MISSION' AND a.assignment_id IS NULL)
    OR (o.duty_status <> 'ON_MISSION' AND a.assignment_id IS NOT NULL)

UNION ALL

SELECT 'overlapping_operator_assignments' AS invariant_check,
       COUNT(*) AS violation_count
  FROM assignments a1
  JOIN assignments a2
    ON a1.operator_id = a2.operator_id
   AND a1.assignment_id < a2.assignment_id
   AND a1.assigned_at < COALESCE(a2.resolved_at, NOW(3))
   AND a2.assigned_at < COALESCE(a1.resolved_at, NOW(3));
