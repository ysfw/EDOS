package com.edos.citizen;

import com.edos.citizen.dto.IncidentResponse;
import com.edos.citizen.dto.ReportIncidentRequest;
import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.IncidentCreatedPayload;
import com.edos.common.DispatchService;
import com.edos.common.constants.Roles;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.security.access.AccessDeniedException;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.Map;
import java.sql.Timestamp;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class IncidentServiceTest {

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final DispatchService dispatchService = mock(DispatchService.class);
    private final RealtimeEventPublisher publisher = mock(RealtimeEventPublisher.class);
    private final IncidentService service = new IncidentService(jdbc, dispatchService, publisher);

    @Test
    void reportsCommittedPendingIncidentBeforeSignalingDispatchWithoutReadingItBack() throws Exception {
        var connection = mock(Connection.class);
        var statement = mock(PreparedStatement.class);
        when(connection.prepareStatement(contains("description, created_at"), eq(Statement.RETURN_GENERATED_KEYS)))
                .thenReturn(statement);
        when(jdbc.update(any(PreparedStatementCreator.class), any(KeyHolder.class))).thenAnswer(call -> {
            call.<PreparedStatementCreator>getArgument(0).createPreparedStatement(connection);
            call.<KeyHolder>getArgument(1).getKeyList().add(Map.of("GENERATED_KEY", 10L));
            return 1;
        });

        IncidentResponse response = service.report(1L, new ReportIncidentRequest(31.2, 29.9, 3, " Collision "));
        assertEquals(new IncidentResponse(10L, 1L, 31.2, 29.9, 3, "Collision", "PENDING",
                response.createdAt(), null, null, null, null), response);
        assertEquals(0, response.createdAt().getNano() % 1_000_000);
        verify(statement).setTimestamp(6, Timestamp.from(response.createdAt()));
        verify(statement).setString(5, "Collision");
        var order = inOrder(jdbc, publisher, dispatchService);
        order.verify(jdbc).update(any(PreparedStatementCreator.class), any(KeyHolder.class));
        order.verify(publisher).publishIncidentCreated(new IncidentCreatedPayload(
                10L, 1L, 31.2, 29.9, 3, "Collision", "PENDING", response.createdAt()));
        order.verify(dispatchService).signalDispatch("incident_report");
        verifyNoMoreInteractions(jdbc, publisher, dispatchService);
    }

    @Test
    void mapRowReturnsNullOperatorIdWhenUnassigned() throws Exception {
        ResultSet rs = mock(ResultSet.class);
        when(rs.getLong("incident_id")).thenReturn(10L);
        when(rs.getLong("citizen_id")).thenReturn(1L);
        when(rs.getDouble("lat")).thenReturn(31.2);
        when(rs.getDouble("lon")).thenReturn(29.9);
        when(rs.getInt("severity")).thenReturn(3);
        when(rs.getString("description")).thenReturn("Collision");
        when(rs.getString("status")).thenReturn("PENDING");
        when(rs.getTimestamp("created_at")).thenReturn(Timestamp.from(Instant.now()));
        when(rs.getObject("operator_id", Long.class)).thenReturn(null);

        IncidentResponse res = service.mapRow(rs);
        assertNull(res.operatorId());
    }

    @Test
    void getByIdDeniesUnassignedOperator() {
        var pending = new IncidentResponse(
                10L, 1L, 31.2, 29.9, 3, "Collision", "PENDING", Instant.now(), null, null, null, null
        );
        when(jdbc.queryForObject(anyString(), org.mockito.ArgumentMatchers.<RowMapper<IncidentResponse>>any(), eq(10L))).thenReturn(pending);

        assertThrows(AccessDeniedException.class, () -> service.getById(10L, 99L, Roles.OPERATOR));
    }

    @Test
    void getByIdAllowsAssignedOperatorAndAdmin() {
        var assigned = new IncidentResponse(
                10L, 1L, 31.2, 29.9, 3, "Collision", "ASSIGNED", Instant.now(), 99L, Instant.now(), null, null
        );
        when(jdbc.queryForObject(anyString(), org.mockito.ArgumentMatchers.<RowMapper<IncidentResponse>>any(), eq(10L))).thenReturn(assigned);

        assertEquals(10L, service.getById(10L, 99L, Roles.OPERATOR).incidentId());
        assertEquals(10L, service.getById(10L, 5L, Roles.ADMIN).incidentId());
    }
}
