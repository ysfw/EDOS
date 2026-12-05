package com.edos.operator;

import com.edos.common.DispatchService;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.IncidentConstants;
import com.edos.operator.dto.AssignmentResponse;
import com.edos.operator.dto.LocationUpdateRequest;
import com.edos.operator.dto.OperatorDutyResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.NoSuchElementException;

@Service
@RequiredArgsConstructor
public class OperatorService {

    private static final String SELECT_DUTY_SQL = """
            SELECT o.operator_id, o.duty_status,
                   ST_Latitude(l.coordinates) AS latitude,
                   ST_Longitude(l.coordinates) AS longitude,
                   l.updated_at
            FROM operators o
            JOIN operator_current_locations l ON l.operator_id = o.operator_id
            WHERE o.operator_id = ?
            """;

    private static final String SELECT_ACTIVE_ASSIGNMENT_SQL = """
            SELECT a.assignment_id, a.incident_id, a.operator_id,
                   i.status AS incident_status, o.duty_status AS operator_status,
                   a.assigned_at, a.arrived_at, a.resolved_at
            FROM assignments a
            JOIN incidents i ON i.incident_id = a.incident_id
            JOIN operators o ON o.operator_id = a.operator_id
            WHERE a.operator_id = ? AND a.resolved_at IS NULL
            """;

    private final JdbcTemplate jdbc;
    private final DispatchService dispatchService;

    public OperatorDutyResponse goOnDuty(long operatorId, LocationUpdateRequest req) {
        validateCoordinates(req);
        jdbc.query("CALL sp_go_on_duty(?, ?, ?)", (rs, rowNum) -> null, operatorId, req.lat(), req.lon());
        dispatchService.dispatchNext();

        return jdbc.queryForObject(
                SELECT_DUTY_SQL,
                (rs, rowNum) -> new OperatorDutyResponse(
                        rs.getLong("operator_id"),
                        rs.getString("duty_status"),
                        rs.getDouble("latitude"),
                        rs.getDouble("longitude"),
                        toInstant(rs.getTimestamp("updated_at"))
                ),
                operatorId
        );
    }

    public OperatorDutyResponse goOffDuty(long operatorId) {
        return jdbc.queryForObject(
                "CALL sp_go_off_duty(?)",
                (rs, rowNum) -> new OperatorDutyResponse(
                        rs.getLong("operator_id"),
                        rs.getString("duty_status"),
                        null,
                        null,
                        null
                ),
                operatorId
        );
    }

    public OperatorDutyResponse updateLocation(long operatorId, LocationUpdateRequest req) {
        validateCoordinates(req);
        jdbc.update(
                "INSERT INTO operator_current_locations (operator_id, coordinates, updated_at) " +
                "VALUES (?, ST_SRID(POINT(?, ?), " + IncidentConstants.SRID_WGS84 + "), CURRENT_TIMESTAMP(3)) " +
                "ON DUPLICATE KEY UPDATE coordinates = ST_SRID(POINT(?, ?), " + IncidentConstants.SRID_WGS84 + "), " +
                "updated_at = CURRENT_TIMESTAMP(3)",
                operatorId, req.lon(), req.lat(), req.lon(), req.lat()
        );
        return jdbc.queryForObject(
                SELECT_DUTY_SQL,
                (rs, rowNum) -> new OperatorDutyResponse(
                        rs.getLong("operator_id"),
                        rs.getString("duty_status"),
                        rs.getDouble("latitude"),
                        rs.getDouble("longitude"),
                        toInstant(rs.getTimestamp("updated_at"))
                ),
                operatorId
        );
    }

    public AssignmentResponse getActiveAssignment(long operatorId) {
        try {
            return jdbc.queryForObject(
                    SELECT_ACTIVE_ASSIGNMENT_SQL,
                    (rs, rowNum) -> new AssignmentResponse(
                            rs.getLong("assignment_id"),
                            rs.getLong("incident_id"),
                            rs.getLong("operator_id"),
                            rs.getString("incident_status"),
                            rs.getString("operator_status"),
                            toInstant(rs.getTimestamp("assigned_at")),
                            toInstant(rs.getTimestamp("arrived_at")),
                            toInstant(rs.getTimestamp("resolved_at"))
                    ),
                    operatorId
            );
        } catch (EmptyResultDataAccessException ex) {
            throw new NoSuchElementException("No active assignment for operator: " + operatorId);
        }
    }

    public AssignmentResponse markArrived(long assignmentId, long operatorId) {
        return jdbc.queryForObject(
                "CALL sp_mark_arrived(?, ?)",
                (rs, rowNum) -> new AssignmentResponse(
                        rs.getLong("assignment_id"),
                        rs.getLong("incident_id"),
                        rs.getLong("operator_id"),
                        rs.getString("incident_status"),
                        null,
                        toInstant(rs.getTimestamp("assigned_at")),
                        toInstant(rs.getTimestamp("arrived_at")),
                        null
                ),
                assignmentId,
                operatorId
        );
    }

    public AssignmentResponse markResolved(long assignmentId, long operatorId) {
        AssignmentResponse resolved = jdbc.queryForObject(
                "CALL sp_mark_resolved(?, ?)",
                (rs, rowNum) -> new AssignmentResponse(
                        rs.getLong("assignment_id"),
                        rs.getLong("incident_id"),
                        rs.getLong("operator_id"),
                        rs.getString("incident_status"),
                        rs.getString("operator_status"),
                        toInstant(rs.getTimestamp("assigned_at")),
                        toInstant(rs.getTimestamp("arrived_at")),
                        toInstant(rs.getTimestamp("resolved_at"))
                ),
                assignmentId,
                operatorId
        );
        dispatchService.dispatchNext();
        return resolved;
    }

    private void validateCoordinates(LocationUpdateRequest req) {
        if (!Double.isFinite(req.lat()) || !Double.isFinite(req.lon())) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_COORDINATES);
        }
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
