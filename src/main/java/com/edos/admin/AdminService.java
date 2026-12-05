package com.edos.admin;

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
