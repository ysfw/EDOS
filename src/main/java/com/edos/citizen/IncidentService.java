package com.edos.citizen;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.NoSuchElementException;

import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import com.edos.citizen.dto.IncidentResponse;
import com.edos.citizen.dto.ReportIncidentRequest;
import com.edos.common.DispatchService;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.IncidentConstants;
import com.edos.common.constants.Roles;

import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.IncidentCreatedPayload;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class IncidentService {

    private static final String SELECT_INCIDENT_SQL = """
            SELECT i.incident_id, i.citizen_id,
                   ST_Latitude(i.location) AS lat, ST_Longitude(i.location) AS lon,
                   i.severity, i.description, i.status, i.created_at,
                   a.operator_id, a.assigned_at, a.arrived_at, a.resolved_at
            FROM incidents i
            LEFT JOIN assignments a ON a.incident_id = i.incident_id
            """;

    private final JdbcTemplate jdbc;
    private final DispatchService dispatchService;
    private final RealtimeEventPublisher realtimeEventPublisher;

    public IncidentResponse report(long citizenId, ReportIncidentRequest req) {
        if (!Double.isFinite(req.lat()) || !Double.isFinite(req.lon())) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_COORDINATES);
        }

        Instant createdAt = Instant.now().truncatedTo(ChronoUnit.MILLIS);
        String description = req.description().trim();
        KeyHolder keys = new GeneratedKeyHolder();
        // MySQL SRID 4326 expects POINT(lat lon)
        jdbc.update(con -> {
            PreparedStatement ps = con.prepareStatement(
                    "INSERT INTO incidents (citizen_id, location, severity, description, created_at) " +
                    "VALUES (?, ST_GeomFromText(CONCAT('POINT(', ?, ' ', ?, ')'), " + IncidentConstants.SRID_WGS84 + "), ?, ?, ?)",
                    Statement.RETURN_GENERATED_KEYS
            );
            ps.setLong(1, citizenId);
            ps.setDouble(2, req.lat());
            ps.setDouble(3, req.lon());
            ps.setInt(4, req.severity());
            ps.setString(5, description);
            ps.setTimestamp(6, Timestamp.from(createdAt));
            return ps;
        }, keys);

        Number key = keys.getKey();
        if (key == null) {
            throw new IllegalStateException("Failed to retrieve generated incident_id");
        }
        long incidentId = key.longValue();
        var response = new IncidentResponse(incidentId, citizenId, req.lat(), req.lon(), req.severity(),
                description, "PENDING", createdAt, null, null, null, null);
        realtimeEventPublisher.publishIncidentCreated(new IncidentCreatedPayload(
                incidentId, citizenId, req.lat(), req.lon(), req.severity(), description, "PENDING", createdAt));
        dispatchService.signalDispatch("incident_report");
        return response;
    }

    public IncidentResponse getById(long incidentId, long requesterId, String requesterRole) {
        IncidentResponse incident;
        try {
            incident = jdbc.queryForObject(
                    SELECT_INCIDENT_SQL + " WHERE i.incident_id = ?",
                    (rs, rowNum) -> mapRow(rs),
                    incidentId
            );
        } catch (EmptyResultDataAccessException ex) {
            throw new NoSuchElementException(ErrorMessages.INCIDENT_NOT_FOUND + incidentId);
        }

        boolean allowed = switch (requesterRole) {
            case Roles.ADMIN -> true;
            case Roles.CITIZEN -> incident.citizenId() == requesterId;
            case Roles.OPERATOR -> incident.operatorId() != null && incident.operatorId() == requesterId;
            case null, default -> false;
        };
        if (!allowed) {
            throw new AccessDeniedException(ErrorMessages.INCIDENT_FORBIDDEN);
        }
        return incident;
    }

    public List<IncidentResponse> listForCitizen(long citizenId) {
        return jdbc.query(
                SELECT_INCIDENT_SQL + " WHERE i.citizen_id = ? ORDER BY i.created_at DESC LIMIT ?",
                (rs, rowNum) -> mapRow(rs),
                citizenId,
                IncidentConstants.DEFAULT_LIST_LIMIT
        );
    }

    public List<IncidentResponse> listAll(String status, Integer limit) {
        String normalized = status == null || status.isBlank() ? null : status.trim().toUpperCase();
        if (normalized != null && !IncidentConstants.INCIDENT_STATUSES.contains(normalized)) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_INCIDENT_STATUS);
        }
        int effectiveLimit = limit == null
                ? IncidentConstants.ADMIN_DEFAULT_LIMIT
                : Math.max(1, Math.min(limit, IncidentConstants.ADMIN_MAX_LIMIT));
 
        if (normalized == null) {
            return jdbc.query(
                    SELECT_INCIDENT_SQL + " ORDER BY i.created_at DESC LIMIT ?",
                    (rs, rowNum) -> mapRow(rs),
                    effectiveLimit
            );
        }
        return jdbc.query(
                SELECT_INCIDENT_SQL + " WHERE i.status = ? ORDER BY i.created_at DESC LIMIT ?",
                (rs, rowNum) -> mapRow(rs),
                normalized,
                effectiveLimit
        );
    }

    IncidentResponse mapRow(ResultSet rs) throws SQLException {
        return new IncidentResponse(
                rs.getLong("incident_id"),
                rs.getLong("citizen_id"),
                rs.getDouble("lat"),
                rs.getDouble("lon"),
                rs.getInt("severity"),
                rs.getString("description"),
                rs.getString("status"),
                toInstant(rs.getTimestamp("created_at")),
                rs.getObject("operator_id", Long.class),
                toInstant(rs.getTimestamp("assigned_at")),
                toInstant(rs.getTimestamp("arrived_at")),
                toInstant(rs.getTimestamp("resolved_at"))
        );
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
