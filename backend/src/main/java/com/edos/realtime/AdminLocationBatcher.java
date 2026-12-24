package com.edos.realtime;

import com.edos.realtime.contract.OperatorLocationItem;
import com.edos.realtime.contract.OperatorLocationsBatchPayload;
import com.edos.realtime.contract.WsEnvelope;
import com.edos.realtime.contract.WsEventTypes;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.DistributionSummary;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;

import java.time.Instant;
import java.util.ArrayList;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

@Slf4j
@Component
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class AdminLocationBatcher {
    private final WsSessionRegistry registry;
    private final ObjectMapper mapper;
    private final Executor adminOutboundExecutor;
    private final MeterRegistry meters;
    private final DistributionSummary batchSize;
    private final ConcurrentHashMap<Long, OperatorLocationItem> dirtyLocations = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Long, Instant> offDutyTimestamps = new ConcurrentHashMap<>();
    private final AtomicBoolean flushQueued = new AtomicBoolean();

    public AdminLocationBatcher(WsSessionRegistry registry, ObjectMapper mapper,
                               @Qualifier("adminOutboundExecutor") Executor adminOutboundExecutor,
                               MeterRegistry meters) {
        this.registry = registry;
        this.mapper = mapper;
        this.adminOutboundExecutor = adminOutboundExecutor;
        this.meters = meters;
        this.batchSize = meters.summary("ws.admin.location_batch.size");
    }

    void record(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus) {
        if (!registry.hasAdmins() || "OFF_DUTY".equals(dutyStatus)) {
            return;
        }
        var item = new OperatorLocationItem(operatorId, lat, lon, updatedAt);
        dirtyLocations.compute(operatorId, (id, previous) -> {
            Instant offDutyAt = offDutyTimestamps.get(id);
            if (offDutyAt != null) {
                if (!updatedAt.isAfter(offDutyAt)) {
                    return previous;
                }
                offDutyTimestamps.remove(id, offDutyAt);
            }
            return previous == null || !updatedAt.isBefore(previous.updatedAt()) ? item : previous;
        });
    }

    void evictOnAdminLane(long operatorId) {
        dirtyLocations.remove(operatorId);
    }

    void markOffDutyOnAdminLane(long operatorId, Instant updatedAt) {
        offDutyTimestamps.put(operatorId, updatedAt);
        evictOnAdminLane(operatorId);
    }

    @Scheduled(fixedDelayString = "${app.ws.admin-location-batch-ms:500}")
    void scheduleFlush() {
        if (registry.hasAdmins() && !dirtyLocations.isEmpty() && flushQueued.compareAndSet(false, true)) {
            try {
                adminOutboundExecutor.execute(() -> {
                    try {
                        flushOnAdminLane();
                    } finally {
                        flushQueued.set(false);
                    }
                });
            } catch (RejectedExecutionException ex) {
                flushQueued.set(false);
                log.debug("Admin location flush submission rejected", ex);
            }
        }
    }

    void flushOnAdminLane() {
        var updates = new ArrayList<OperatorLocationItem>();
        for (long operatorId : dirtyLocations.keySet()) {
            OperatorLocationItem item = dirtyLocations.remove(operatorId);
            if (item != null) {
                updates.add(item);
            }
        }
        if (updates.isEmpty() || !registry.hasAdmins()) {
            return;
        }
        String type = WsEventTypes.OPERATOR_LOCATIONS_BATCH;
        try {
            var envelope = new WsEnvelope<>(1, type, Instant.now(), new OperatorLocationsBatchPayload(updates));
            var frame = new TextMessage(mapper.writeValueAsString(envelope));
            for (ManagedSession session : registry.adminSessions()) {
                String outcome = session.enqueue(frame) ? "delivered" : "send_failed";
                meters.counter("ws.push.total", "type", type, "role", "ADMIN", "outcome", outcome).increment();
            }
            batchSize.record(updates.size());
        } catch (JsonProcessingException | RuntimeException ex) {
            meters.counter("ws.push.total", "type", type, "role", "ADMIN", "outcome", "send_failed").increment();
            log.warn("Could not publish Admin location batch", ex);
        }
    }
}
