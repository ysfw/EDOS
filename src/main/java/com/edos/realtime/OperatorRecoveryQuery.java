package com.edos.realtime;

import com.edos.realtime.contract.AssignmentPushedPayload;
import lombok.RequiredArgsConstructor;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.util.Optional;

@Repository
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class OperatorRecoveryQuery {
    private static final String SELECT_ACTIVE_ASSIGNMENT = """
            SELECT a.assignment_id, a.incident_id, a.operator_id, i.status, i.severity, i.description,
                   ST_Latitude(i.location) AS lat, ST_Longitude(i.location) AS lon, a.assigned_at, a.arrived_at
            FROM assignments a
            JOIN incidents i ON i.incident_id = a.incident_id
            WHERE a.active_operator_id = ?
            """;

    private final JdbcTemplate jdbc;

    public Optional<AssignmentPushedPayload> findActiveAssignment(long operatorId) {
        return jdbc.query(SELECT_ACTIVE_ASSIGNMENT, (rs, rowNum) -> {
            Timestamp arrivedAt = rs.getTimestamp("arrived_at");
            return new AssignmentPushedPayload(rs.getLong("assignment_id"), rs.getLong("incident_id"),
                    rs.getLong("operator_id"), rs.getString("status"), rs.getInt("severity"),
                    rs.getString("description"), rs.getDouble("lat"), rs.getDouble("lon"),
                    rs.getTimestamp("assigned_at").toInstant(), arrivedAt == null ? null : arrivedAt.toInstant(),
                    null);
        }, operatorId).stream().findFirst();
    }
}
