package com.edos.common;

import com.edos.realtime.RealtimeEventPublisher;
import com.edos.realtime.contract.AssignmentPushedPayload;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@Slf4j
@Service
public class DispatchService {

    private final JdbcTemplate jdbc;
    private final RealtimeEventPublisher realtimeEventPublisher;
    private final MeterRegistry meterRegistry;
    private final Executor dispatchDrainExecutor;
    private final int maxWorkers;
    private final AtomicBoolean pendingSignal = new AtomicBoolean();
    private final AtomicInteger activeWorkers = new AtomicInteger();

    public DispatchService(
            JdbcTemplate jdbc, RealtimeEventPublisher realtimeEventPublisher, MeterRegistry meterRegistry,
            @Qualifier("dispatchDrainExecutor") Executor dispatchDrainExecutor,
            @Value("${app.dispatch.worker-threads:3}") int maxWorkers) {
        this.jdbc = jdbc;
        this.realtimeEventPublisher = realtimeEventPublisher;
        this.meterRegistry = meterRegistry;
        this.dispatchDrainExecutor = dispatchDrainExecutor;
        this.maxWorkers = maxWorkers;
    }

    @Scheduled(fixedDelayString = "${app.dispatch.fallback-ms:2000}")
    public void sweepPending() {
        signalDispatch("fallback_sweep");
    }

    public void signalDispatch(String trigger) {
        pendingSignal.set(true);
        startWorkerIfPending(trigger);
    }

    private void startWorkerIfPending(String trigger) {
        while (pendingSignal.get()) {
            int workers = activeWorkers.get();
            if (workers >= maxWorkers) {
                return;
            }
            if (!activeWorkers.compareAndSet(workers, workers + 1)) {
                continue;
            }
            try {
                dispatchDrainExecutor.execute(() -> drain(trigger));
            } catch (RejectedExecutionException ex) {
                activeWorkers.decrementAndGet();
                log.debug("Dispatch worker submission rejected", ex);
            }
            return;
        }
    }

    private void drain(String trigger) {
        boolean yielded = false;
        try {
            while (!Thread.currentThread().isInterrupted()) {
                pendingSignal.getAndSet(false);
                DispatchAttempt attempt = dispatchNextOnce(trigger);
                switch (attempt.outcome()) {
                    case DISPATCHED -> realtimeEventPublisher.publishAssignmentDispatched(
                            attempt.row().assignment(), attempt.row().citizenId());
                    case EMPTY, ERROR -> {
                        return;
                    }
                    case CONTENTION -> {
                        int previous = activeWorkers.getAndUpdate(count -> count > 1 ? count - 1 : count);
                        if (previous > 1) {
                            yielded = true;
                            pendingSignal.set(true);
                            // A remaining worker may have exited before the signal was armed.
                            if (activeWorkers.get() == 0) {
                                startWorkerIfPending(trigger);
                            }
                            return;
                        }
                        Thread.sleep(100);
                    }
                }
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } catch (RuntimeException ex) {
            log.error("Dispatch drain worker failed", ex);
        } finally {
            if (!yielded) {
                activeWorkers.decrementAndGet();
                if (pendingSignal.get() && !Thread.currentThread().isInterrupted()) {
                    startWorkerIfPending(trigger);
                }
            }
        }
    }

    DispatchAttempt dispatchNextOnce(String trigger) {
        try {
            List<DispatchedAssignmentRow> rows;
            try {
                rows = queryAssignment();
            } catch (TransientDataAccessException first) {
                rows = queryAssignment();
            }
            if (rows.isEmpty()) {
                return recordAttempt(trigger, "empty", DispatchOutcome.EMPTY, null);
            }
            return recordAttempt(trigger, "dispatched", DispatchOutcome.DISPATCHED, rows.getFirst());
        } catch (TransientDataAccessException | CannotGetJdbcConnectionException ex) {
            return recordAttempt(trigger, "retry_exhausted", DispatchOutcome.CONTENTION, null);
        } catch (DataAccessException ex) {
            log.error("sp_dispatch_next failed", ex);
            return recordAttempt(trigger, "error", DispatchOutcome.ERROR, null);
        }
    }

    private List<DispatchedAssignmentRow> queryAssignment() {
        return jdbc.query("CALL sp_dispatch_next()", (rs, rowNum) -> new DispatchedAssignmentRow(
                new AssignmentPushedPayload(
                        rs.getLong("assignment_id"), rs.getLong("incident_id"), rs.getLong("operator_id"),
                        "ASSIGNED", rs.getInt("severity"), rs.getString("description"),
                        rs.getDouble("incident_lat"), rs.getDouble("incident_lng"),
                        rs.getTimestamp("assigned_at").toInstant(), null,
                        rs.getObject("dispatch_distance_m", Double.class)),
                rs.getLong("citizen_id")));
    }

    private DispatchAttempt recordAttempt(String trigger, String metricOutcome, DispatchOutcome outcome,
                                          DispatchedAssignmentRow row) {
        meterRegistry.counter("dispatch.attempts.total", "trigger", trigger, "outcome", metricOutcome).increment();
        return new DispatchAttempt(outcome, row);
    }

    enum DispatchOutcome { DISPATCHED, EMPTY, CONTENTION, ERROR }

    record DispatchedAssignmentRow(AssignmentPushedPayload assignment, long citizenId) {}

    record DispatchAttempt(DispatchOutcome outcome, DispatchedAssignmentRow row) {}
}
