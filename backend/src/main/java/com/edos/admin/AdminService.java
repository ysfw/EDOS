package com.edos.admin;

import com.edos.admin.dto.AdminStatsResponse;
import com.edos.admin.dto.OperatorResponse;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.IncidentConstants;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;

@Service
@RequiredArgsConstructor
public class AdminService {

    // Active mission = assignment not yet resolved (same predicate as uq_active_operator)
    private static final String SELECT_OPERATOR_SQL = """
            SELECT o.operator_id, u.full_name, o.duty_status,
                   ST_Latitude(l.coordinates)  AS lat,
                   ST_Longitude(l.coordinates) AS lon,
                   l.updated_at AS location_updated_at,
                   a.incident_id AS active_incident_id
            FROM operators o
            JOIN users u ON u.user_id = o.operator_id
            LEFT JOIN operator_current_locations l ON l.operator_id = o.operator_id
            LEFT JOIN assignments a ON a.operator_id = o.operator_id AND a.resolved_at IS NULL
            """;

    private final JdbcTemplate jdbc;

    public List<OperatorResponse> listOperators(String dutyStatus) {
        String normalized = dutyStatus == null || dutyStatus.isBlank() ? null : dutyStatus.trim().toUpperCase();
        if (normalized != null && !IncidentConstants.DUTY_STATUSES.contains(normalized)) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_DUTY_STATUS);
        }
        if (normalized == null) {
            return jdbc.query(SELECT_OPERATOR_SQL + " ORDER BY o.operator_id", (rs, n) -> mapRow(rs));
        }
        return jdbc.query(
                SELECT_OPERATOR_SQL + " WHERE o.duty_status = ? ORDER BY o.operator_id",
                (rs, n) -> mapRow(rs),
                normalized
        );
    }

    public AdminStatsResponse getStats(int windowMinutes) {
        if (windowMinutes < 0) {
            throw new IllegalArgumentException("windowMinutes must be >= 0");
        }

        IncidentStatsRow inc = windowMinutes == 0
                ? jdbc.queryForObject("""
                        SELECT COUNT(*) AS total_incidents,
                               COALESCE(
                                   COUNT(*) / NULLIF(TIMESTAMPDIFF(SECOND, MIN(created_at), NOW(3)) / 3600.0, 0),
                                   0.0
                               ) AS incidents_per_hour,
                               ROUND(AVG(response_time_sec), 2) AS avg_response_time_sec,
                               ROUND(MIN(response_time_sec), 2) AS min_response_time_sec,
                               ROUND(MAX(response_time_sec), 2) AS max_response_time_sec,
                               ROUND(AVG(dispatch_latency_sec), 2) AS avg_dispatch_latency_sec
                        FROM v_incident_response_metrics
                        """, (rs, n) -> mapIncidentStats(rs))
                : jdbc.queryForObject("""
                        SELECT COUNT(*) AS total_incidents,
                               COUNT(*) * (60.0 / ?) AS incidents_per_hour,
                               ROUND(AVG(response_time_sec), 2) AS avg_response_time_sec,
                               ROUND(MIN(response_time_sec), 2) AS min_response_time_sec,
                               ROUND(MAX(response_time_sec), 2) AS max_response_time_sec,
                               ROUND(AVG(dispatch_latency_sec), 2) AS avg_dispatch_latency_sec
                        FROM v_incident_response_metrics
                        WHERE created_at >= NOW(3) - INTERVAL ? MINUTE
                        """, (rs, n) -> mapIncidentStats(rs), windowMinutes, windowMinutes);

        UtilizationRow util = jdbc.queryForObject("""
                SELECT total_operators, available_operators, on_mission_operators, off_duty_operators, utilization_pct
                FROM v_admin_unit_utilization
                """, (rs, n) -> new UtilizationRow(
                rs.getInt("total_operators"),
                rs.getInt("available_operators"),
                rs.getInt("on_mission_operators"),
                rs.getInt("off_duty_operators"),
                rs.getDouble("utilization_pct")
        ));

        return new AdminStatsResponse(
                windowMinutes,
                inc.totalIncidents(),
                Math.round(inc.incidentsPerHour() * 100.0) / 100.0,
                inc.avgResponseTimeSec(),
                inc.minResponseTimeSec(),
                inc.maxResponseTimeSec(),
                inc.avgDispatchLatencySec(),
                util.totalOperators(),
                util.availableOperators(),
                util.onMissionOperators(),
                util.offDutyOperators(),
                util.utilizationPct()
        );
    }

    private IncidentStatsRow mapIncidentStats(ResultSet rs) throws SQLException {
        return new IncidentStatsRow(
                rs.getLong("total_incidents"),
                rs.getDouble("incidents_per_hour"),
                rs.getObject("avg_response_time_sec", Double.class),
                rs.getObject("min_response_time_sec", Double.class),
                rs.getObject("max_response_time_sec", Double.class),
                rs.getObject("avg_dispatch_latency_sec", Double.class)
        );
    }

    private record IncidentStatsRow(
            long totalIncidents,
            double incidentsPerHour,
            Double avgResponseTimeSec,
            Double minResponseTimeSec,
            Double maxResponseTimeSec,
            Double avgDispatchLatencySec
    ) {}

    private record UtilizationRow(
            int totalOperators,
            int availableOperators,
            int onMissionOperators,
            int offDutyOperators,
            double utilizationPct
    ) {}

    private OperatorResponse mapRow(ResultSet rs) throws SQLException {
        return new OperatorResponse(
                rs.getLong("operator_id"),
                rs.getString("full_name"),
                rs.getString("duty_status"),
                rs.getObject("lat", Double.class),
                rs.getObject("lon", Double.class),
                toInstant(rs.getTimestamp("location_updated_at")),
                rs.getObject("active_incident_id", Long.class)
        );
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
