package com.edos.operator;

import com.edos.common.DispatchService;
import com.edos.operator.dto.AssignmentResponse;
import com.edos.operator.dto.LocationUpdateRequest;
import com.edos.operator.dto.OperatorDutyResponse;
import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.IncidentUpdatedPayload;
import com.edos.realtime.contract.OperatorStatusChangedPayload;
import org.junit.jupiter.api.Test;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.NoSuchElementException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class OperatorServiceTest {
    private static final Instant ASSIGNED = Instant.parse("2026-12-19T20:15:00Z");
    private static final Instant ARRIVED = ASSIGNED.plusSeconds(10);
    private static final Instant RESOLVED = ARRIVED.plusSeconds(10);
    private static final LocationUpdateRequest LOCATION = new LocationUpdateRequest(31.2, 29.9);

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final DispatchService dispatch = mock(DispatchService.class);
    private final RealtimeEventPublisher publisher = mock(RealtimeEventPublisher.class);
    private final OperatorService service = new OperatorService(jdbc, dispatch, publisher);

    @Test
    void getDutyStatusReturnsPopulatedLocation() throws SQLException {
        ResultSet row = nullableDutyRow("AVAILABLE", 31.2, 29.9, ASSIGNED);
        when(jdbc.queryForObject(contains("LEFT JOIN operator_current_locations"),
                org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(), eq(12L)))
                .thenAnswer(call -> call.<RowMapper<OperatorDutyResponse>>getArgument(1).mapRow(row, 0));

        assertThat(service.getDutyStatus(12L))
                .isEqualTo(new OperatorDutyResponse(12L, "AVAILABLE", 31.2, 29.9, ASSIGNED));
        verifyNoInteractions(publisher, dispatch);
    }

    @Test
    void getDutyStatusReturnsNullCoordinatesForUnlocatedOperator() throws SQLException {
        ResultSet row = nullableDutyRow("OFF_DUTY", null, null, null);
        when(jdbc.queryForObject(contains("LEFT JOIN operator_current_locations"),
                org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(), eq(12L)))
                .thenAnswer(call -> call.<RowMapper<OperatorDutyResponse>>getArgument(1).mapRow(row, 0));

        assertThat(service.getDutyStatus(12L))
                .isEqualTo(new OperatorDutyResponse(12L, "OFF_DUTY", null, null, null));
        verifyNoInteractions(publisher, dispatch);
    }

    @Test
    void getDutyStatusThrowsNotFoundWhenOperatorMissing() {
        when(jdbc.queryForObject(contains("LEFT JOIN operator_current_locations"),
                org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(), eq(999L)))
                .thenThrow(new EmptyResultDataAccessException(1));

        assertThatThrownBy(() -> service.getDutyStatus(999L))
                .isInstanceOf(NoSuchElementException.class)
                .hasMessageContaining("999");
        verifyNoInteractions(publisher, dispatch);
    }

    @Test
    void onDutyUsesProcedureResultAndPublishesOnlyStatusBeforeDispatch() throws SQLException {
        ResultSet row = dutyRow("AVAILABLE");
        String sql = "CALL sp_go_on_duty(?, ?, ?)";
        when(jdbc.queryForObject(eq(sql), org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(),
                eq(12L), eq(31.2), eq(29.9)))
                .thenAnswer(call -> call.<RowMapper<OperatorDutyResponse>>getArgument(1).mapRow(row, 0));

        assertThat(service.goOnDuty(12L, LOCATION))
                .isEqualTo(new OperatorDutyResponse(12L, "AVAILABLE", 31.2, 29.9, ASSIGNED));
        var order = inOrder(publisher, dispatch);
        order.verify(publisher).publishOperatorStatusChanged(
                new OperatorStatusChangedPayload(12L, "AVAILABLE", 31.2, 29.9, null, ASSIGNED));
        order.verify(dispatch).signalDispatch("operator_on_duty");
        verify(jdbc).queryForObject(eq(sql), org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(),
                eq(12L), eq(31.2), eq(29.9));
        verifyNoMoreInteractions(jdbc, publisher, dispatch);
    }

    @Test
    void offDutyUsesProcedureTimestampOnlyForEvent() throws SQLException {
        ResultSet row = dutyRow("OFF_DUTY");
        when(jdbc.queryForObject(eq("CALL sp_go_off_duty(?)"), org.mockito.ArgumentMatchers.<RowMapper<Object>>any(), eq(12L)))
                .thenAnswer(call -> call.<RowMapper<Object>>getArgument(1).mapRow(row, 0));

        assertThat(service.goOffDuty(12L)).isEqualTo(new OperatorDutyResponse(12L, "OFF_DUTY", null, null, null));
        verify(publisher).publishOperatorOffDuty(12L, ASSIGNED);
        verifyNoMoreInteractions(publisher, dispatch);
    }

    @Test
    void locationPublishesCurrentDutyStatus() throws SQLException {
        ResultSet row = dutyRow("ON_MISSION");
        String sql = "CALL sp_update_operator_location(?, ?, ?)";
        when(jdbc.queryForObject(eq(sql), org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(),
                eq(12L), eq(31.2), eq(29.9)))
                .thenAnswer(call -> call.<RowMapper<OperatorDutyResponse>>getArgument(1).mapRow(row, 0));

        assertThat(service.updateLocation(12L, LOCATION))
                .isEqualTo(new OperatorDutyResponse(12L, "ON_MISSION", 31.2, 29.9, ASSIGNED));
        var order = inOrder(jdbc, publisher);
        order.verify(jdbc).queryForObject(eq(sql), org.mockito.ArgumentMatchers.<RowMapper<OperatorDutyResponse>>any(),
                eq(12L), eq(31.2), eq(29.9));
        order.verify(publisher).publishOperatorLocation(12L, 31.2, 29.9, ASSIGNED, "ON_MISSION");
        verifyNoMoreInteractions(publisher, dispatch);
    }

    @Test
    void arrivalPublishesIncidentUpdateAndKeepsResponseShape() throws SQLException {
        stubTransition("CALL sp_mark_arrived(?, ?)", "ARRIVED");
        assertThat(service.markArrived(55L, 12L))
                .isEqualTo(new AssignmentResponse(55L, 101L, 12L, "ARRIVED", null, ASSIGNED, ARRIVED, null));
        verify(publisher).publishIncidentUpdated(event("ARRIVED", null));
        verifyNoMoreInteractions(publisher, dispatch);
    }

    @Test
    void resolutionPublishesIncidentAndDutyUpdatesBeforeDispatch() throws SQLException {
        stubTransition("CALL sp_mark_resolved(?, ?)", "RESOLVED");
        assertThat(service.markResolved(55L, 12L))
                .isEqualTo(new AssignmentResponse(55L, 101L, 12L, "RESOLVED", "AVAILABLE", ASSIGNED, ARRIVED, RESOLVED));
        var order = inOrder(publisher, dispatch);
        order.verify(publisher).publishIncidentUpdated(event("RESOLVED", RESOLVED));
        order.verify(publisher).publishOperatorStatusChanged(
                new OperatorStatusChangedPayload(12L, "AVAILABLE", null, null, null, RESOLVED));
        order.verify(dispatch).signalDispatch("assignment_resolved");
        verifyNoMoreInteractions(publisher, dispatch);
    }

    private ResultSet dutyRow(String status) throws SQLException {
        ResultSet row = mock(ResultSet.class);
        when(row.getLong("operator_id")).thenReturn(12L);
        when(row.getString("duty_status")).thenReturn(status);
        when(row.getDouble("latitude")).thenReturn(31.2);
        when(row.getDouble("longitude")).thenReturn(29.9);
        when(row.getTimestamp("updated_at")).thenReturn(Timestamp.from(ASSIGNED));
        return row;
    }

    private ResultSet nullableDutyRow(String status, Double lat, Double lon, Instant updatedAt) throws SQLException {
        ResultSet row = mock(ResultSet.class);
        when(row.getLong("operator_id")).thenReturn(12L);
        when(row.getString("duty_status")).thenReturn(status);
        when(row.getObject("latitude", Double.class)).thenReturn(lat);
        when(row.getObject("longitude", Double.class)).thenReturn(lon);
        when(row.getTimestamp("updated_at")).thenReturn(updatedAt == null ? null : Timestamp.from(updatedAt));
        return row;
    }

    private void stubTransition(String sql, String status) throws SQLException {
        ResultSet row = mock(ResultSet.class);
        when(row.getLong("assignment_id")).thenReturn(55L);
        when(row.getLong("incident_id")).thenReturn(101L);
        when(row.getLong("operator_id")).thenReturn(12L);
        when(row.getLong("citizen_id")).thenReturn(42L);
        when(row.getString("incident_status")).thenReturn(status);
        when(row.getString("operator_status")).thenReturn("AVAILABLE");
        when(row.getTimestamp("assigned_at")).thenReturn(Timestamp.from(ASSIGNED));
        when(row.getTimestamp("arrived_at")).thenReturn(Timestamp.from(ARRIVED));
        when(row.getTimestamp("resolved_at")).thenReturn(Timestamp.from(RESOLVED));
        when(row.getDouble("incident_lat")).thenReturn(31.2);
        when(row.getDouble("incident_lng")).thenReturn(29.9);
        when(row.getInt("severity")).thenReturn(4);
        when(jdbc.queryForObject(eq(sql), org.mockito.ArgumentMatchers.<RowMapper<Object>>any(), eq(55L), eq(12L)))
                .thenAnswer(call -> call.<RowMapper<Object>>getArgument(1).mapRow(row, 0));
    }

    private IncidentUpdatedPayload event(String status, Instant resolvedAt) {
        return new IncidentUpdatedPayload(101, 42, status, 12L, ASSIGNED, ARRIVED, resolvedAt, 31.2, 29.9, 4);
    }
}
