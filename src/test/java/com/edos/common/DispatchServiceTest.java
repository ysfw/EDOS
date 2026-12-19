package com.edos.common;

import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.AssignmentPushedPayload;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.sql.ResultSet;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Queue;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class DispatchServiceTest {
    private static final String SQL = "CALL sp_dispatch_next()";
    private static final Instant ASSIGNED_AT = Instant.parse("2026-12-19T20:15:00Z");

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final RealtimeEventPublisher publisher = mock(RealtimeEventPublisher.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final Queue<Runnable> workers = new ArrayDeque<>();
    private final DispatchService service = new DispatchService(jdbc, publisher, meters, workers::add, 3);

    @Test
    void drainsMultipleRowsAndPublishesMappedAssignmentsWithCitizenIds() throws Exception {
        ResultSet row = mock(ResultSet.class);
        when(row.getLong("assignment_id")).thenReturn(1L, 2L);
        when(row.getLong("incident_id")).thenReturn(10L, 20L);
        when(row.getLong("citizen_id")).thenReturn(100L, 200L);
        when(row.getTimestamp("assigned_at")).thenReturn(Timestamp.from(ASSIGNED_AT));
        when(jdbc.query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<DispatchService.DispatchedAssignmentRow>>any()))
                .thenAnswer(call -> List.of(call.<RowMapper<DispatchService.DispatchedAssignmentRow>>getArgument(1)
                        .mapRow(row, 0)))
                .thenAnswer(call -> List.of(call.<RowMapper<DispatchService.DispatchedAssignmentRow>>getArgument(1)
                        .mapRow(row, 0)))
                .thenReturn(List.of());

        service.signalDispatch("incident_report");
        verifyNoInteractions(jdbc);
        workers.remove().run();

        var order = inOrder(publisher);
        order.verify(publisher).publishAssignmentDispatched(
                new AssignmentPushedPayload(1, 10, 0, "ASSIGNED", 0, null, 0, 0, ASSIGNED_AT, null, null), 100);
        order.verify(publisher).publishAssignmentDispatched(
                new AssignmentPushedPayload(2, 20, 0, "ASSIGNED", 0, null, 0, 0, ASSIGNED_AT, null, null), 200);
        assertThat(counter("dispatched")).isEqualTo(2);
        assertThat(counter("empty")).isEqualTo(1);
    }

    @Test
    void retriesOnceOnTransientLockContention() {
        when(jdbc.query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<Object>>any()))
                .thenThrow(new PessimisticLockingFailureException("deadlock"))
                .thenReturn(List.of());
        assertThat(service.dispatchNextOnce("incident_report").outcome()).isEqualTo(DispatchService.DispatchOutcome.EMPTY);
        verify(jdbc, times(2)).query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<Object>>any());
        assertThat(counter("empty")).isEqualTo(1);
    }

    @Test
    void contendedWorkerYieldsToRemainingWorkerWithoutResubmitting() {
        when(jdbc.query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<Object>>any()))
                .thenThrow(new PessimisticLockingFailureException("deadlock"))
                .thenThrow(new PessimisticLockingFailureException("deadlock"))
                .thenReturn(List.of());
        service.signalDispatch("incident_report");
        service.signalDispatch("incident_report");
        workers.remove().run();
        assertThat(workers).hasSize(1);
        workers.remove().run();
        assertThat(workers).isEmpty();
        assertThat(counter("retry_exhausted")).isEqualTo(1);
        assertThat(counter("empty")).isEqualTo(1);
    }

    @Test
    void lastWorkerBacksOffOnPoolContention() {
        when(jdbc.query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<Object>>any()))
                .thenThrow(new CannotGetJdbcConnectionException("pool timeout"))
                .thenReturn(List.of());
        var direct = new DispatchService(jdbc, publisher, meters, Runnable::run, 3);
        long start = System.nanoTime();
        direct.signalDispatch("incident_report");
        assertThat(System.nanoTime() - start).isGreaterThanOrEqualTo(100_000_000);
        assertThat(counter("retry_exhausted")).isEqualTo(1);
        assertThat(counter("empty")).isEqualTo(1);
    }

    @Test
    void unexpectedFailuresReleaseAllWorkerSlots() {
        when(jdbc.query(eq(SQL), org.mockito.ArgumentMatchers.<RowMapper<Object>>any()))
                .thenThrow(new IllegalStateException("unexpected"))
                .thenThrow(new IllegalStateException("unexpected"))
                .thenThrow(new IllegalStateException("unexpected"))
                .thenReturn(List.of());
        for (int i = 0; i < 4; i++) {
            service.signalDispatch("incident_report");
            workers.remove().run();
        }
        assertThat(counter("empty")).isEqualTo(1);
    }

    private double counter(String outcome) {
        return meters.get("dispatch.attempts.total").tags("trigger", "incident_report", "outcome", outcome)
                .counter().count();
    }
}
