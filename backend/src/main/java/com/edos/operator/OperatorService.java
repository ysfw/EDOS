package com.edos.operator;

import com.edos.common.DispatchService;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.IncidentConstants;
import com.edos.operator.dto.AssignmentResponse;
import com.edos.operator.dto.LocationUpdateRequest;
import com.edos.operator.dto.OperatorDutyResponse;
import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.IncidentUpdatedPayload;
import com.edos.realtime.contract.OperatorStatusChangedPayload;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.sql.ResultSet;
import java.sql.SQLException;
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

    private static final String SELECT_DUTY_STATUS_SQL = """
            SELECT o.operator_id, o.duty_status,
                   ST_Latitude(ocl.coordinates) AS latitude,
                   ST_Longitude(ocl.coordinates) AS longitude,
                   ocl.updated_at
            FROM operators o
            LEFT JOIN operator_current_locations ocl ON o.operator_id = ocl.operator_id
            WHERE o.operator_id = ?
            """;

    private static final String SELECT_ACTIVE_ASSIGNMENT_SQL = """
            SELECT a.assignment_id, a.incident_id, a.operator_id,
                   i.status AS incident_status, o.duty_status AS operator_status,
                   a.assigned_at, a.arrived_at, a.resolved_at
            FROM assignments a
            JOIN incidents i ON i.incident_id = a.incident_id
            JOIN operators o ON o.operator_id = a.operator_id
            WHERE a.active_operator_id = ?
            """;

    private final JdbcTemplate jdbc;
    private final DispatchService dispatchService;
    private final RealtimeEventPublisher realtimeEventPublisher;

    public OperatorDutyResponse getDutyStatus(long operatorId) {
        try {
            return jdbc.queryForObject(
                    SELECT_DUTY_STATUS_SQL,
                    (rs, rowNum) -> mapNullableDuty(rs),
                    operatorId
            );
        } catch (EmptyResultDataAccessException ex) {
            throw new NoSuchElementException("Operator not found: " + operatorId);
        }
    }

    public OperatorDutyResponse goOnDuty(long operatorId, LocationUpdateRequest req) {
        validateCoordinates(req);
        OperatorDutyResponse duty = jdbc.queryForObject("CALL sp_go_on_duty(?, ?, ?)",
                (rs, rowNum) -> mapDuty(rs), operatorId, req.lat(), req.lon());
        realtimeEventPublisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(
                duty.operatorId(), "AVAILABLE", duty.latitude(), duty.longitude(), null, duty.updatedAt()));
        dispatchService.signalDispatch("operator_on_duty");
        return duty;
    }

    public OperatorDutyResponse goOffDuty(long operatorId) {
        OffDutyRow duty = jdbc.queryForObject("CALL sp_go_off_duty(?)", (rs, rowNum) -> new OffDutyRow(
                rs.getLong("operator_id"), rs.getString("duty_status"), toInstant(rs.getTimestamp("updated_at"))
        ), operatorId);
        realtimeEventPublisher.publishOperatorOffDuty(duty.operatorId(), duty.updatedAt());
        return new OperatorDutyResponse(duty.operatorId(), duty.dutyStatus(), null, null, null);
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
        OperatorDutyResponse duty = jdbc.queryForObject(SELECT_DUTY_SQL, (rs, rowNum) -> mapDuty(rs), operatorId);
        realtimeEventPublisher.publishOperatorLocation(
                duty.operatorId(), duty.latitude(), duty.longitude(), duty.updatedAt(), duty.dutyStatus());
        return duty;
    }

    public AssignmentResponse getActiveAssignment(long operatorId) {
        try {
            return jdbc.queryForObject(
                    SELECT_ACTIVE_ASSIGNMENT_SQL,
                    (rs, rowNum) -> mapAssignment(rs, true),
                    operatorId
            );
        } catch (EmptyResultDataAccessException ex) {
            throw new NoSuchElementException("No active assignment for operator: " + operatorId);
        }
    }

    public AssignmentResponse markArrived(long assignmentId, long operatorId) {
        AssignmentTransition transition = jdbc.queryForObject("CALL sp_mark_arrived(?, ?)",
                (rs, rowNum) -> mapTransition(rs, false), assignmentId, operatorId);
        realtimeEventPublisher.publishIncidentUpdated(transition.event());
        return transition.response();
    }

    public AssignmentResponse markResolved(long assignmentId, long operatorId) {
        AssignmentTransition transition = jdbc.queryForObject("CALL sp_mark_resolved(?, ?)",
                (rs, rowNum) -> mapTransition(rs, true), assignmentId, operatorId);
        AssignmentResponse resolved = transition.response();
        realtimeEventPublisher.publishIncidentUpdated(transition.event());
        realtimeEventPublisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(
                resolved.operatorId(), "AVAILABLE", null, null, null, resolved.resolvedAt()));
        dispatchService.signalDispatch("assignment_resolved");
        return resolved;
    }

    private OperatorDutyResponse mapDuty(ResultSet rs) throws SQLException {
        return new OperatorDutyResponse(rs.getLong("operator_id"), rs.getString("duty_status"),
                rs.getDouble("latitude"), rs.getDouble("longitude"), toInstant(rs.getTimestamp("updated_at")));
    }

    // LEFT JOIN yields SQL NULL for unlocated operators; getDouble() would coerce NULL to 0.0.
    private OperatorDutyResponse mapNullableDuty(ResultSet rs) throws SQLException {
        return new OperatorDutyResponse(
                rs.getLong("operator_id"),
                rs.getString("duty_status"),
                rs.getObject("latitude", Double.class),
                rs.getObject("longitude", Double.class),
                toInstant(rs.getTimestamp("updated_at"))
        );
    }

    private AssignmentResponse mapAssignment(ResultSet rs, boolean hasOperatorStatus) throws SQLException {
        return new AssignmentResponse(rs.getLong("assignment_id"), rs.getLong("incident_id"),
                rs.getLong("operator_id"), rs.getString("incident_status"),
                hasOperatorStatus ? rs.getString("operator_status") : null,
                toInstant(rs.getTimestamp("assigned_at")), toInstant(rs.getTimestamp("arrived_at")),
                hasOperatorStatus ? toInstant(rs.getTimestamp("resolved_at")) : null);
    }

    private AssignmentTransition mapTransition(ResultSet rs, boolean resolved) throws SQLException {
        AssignmentResponse response = mapAssignment(rs, resolved);
        return new AssignmentTransition(response, new IncidentUpdatedPayload(
                response.incidentId(), rs.getLong("citizen_id"), resolved ? "RESOLVED" : "ARRIVED",
                response.operatorId(), response.assignedAt(), response.arrivedAt(), response.resolvedAt(),
                rs.getDouble("incident_lat"), rs.getDouble("incident_lng"), rs.getInt("severity")));
    }

    private record OffDutyRow(long operatorId, String dutyStatus, Instant updatedAt) {}

    private record AssignmentTransition(AssignmentResponse response, IncidentUpdatedPayload event) {}

    private void validateCoordinates(LocationUpdateRequest req) {
        if (!Double.isFinite(req.lat()) || !Double.isFinite(req.lon())) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_COORDINATES);
        }
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
