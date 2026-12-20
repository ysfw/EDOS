package com.edos.realtime;

import com.edos.realtime.contract.OperatorStatusChangedPayload;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static com.edos.realtime.WsSessionRegistryTest.*;
import static org.assertj.core.api.Assertions.assertThat;

class AdminLocationBatcherTest {
    private static final Instant TIME = Instant.parse("2026-12-19T20:15:00Z");

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final WsSessionRegistry registry = registry(Runnable::run, meters, 60_000);
    private final ObjectMapper mapper = new ObjectMapper().findAndRegisterModules()
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
    private final Queue<Runnable> adminTasks = new ArrayDeque<>();
    private final AdminLocationBatcher batcher = new AdminLocationBatcher(registry, mapper, adminTasks::add, meters);
    private final WsRealtimeEventPublisher publisher =
            new WsRealtimeEventPublisher(registry, batcher, mapper, adminTasks::add, meters);
    private final List<JsonNode> frames = new ArrayList<>();

    @Test
    void skipsLocationsWithoutAdminsAndWhileOffDuty() {
        batcher.record(1, 31.2, 29.9, TIME, "AVAILABLE");
        connectAdmin();
        batcher.record(2, 31.2, 29.9, TIME, "OFF_DUTY");
        batcher.scheduleFlush();

        assertThat(adminTasks).isEmpty();
        assertThat(frames).isEmpty();
    }

    @Test
    void offDutyEvictsCoordinatesAndSuppressesDelayedLocations() {
        connectAdmin();
        batcher.record(1, 31.2, 29.9, TIME, "AVAILABLE");
        publisher.publishOperatorOffDuty(1, TIME.plusMillis(1));
        batcher.scheduleFlush();
        adminTasks.remove().run();
        batcher.record(1, 31.3, 29.9, TIME, "AVAILABLE");
        adminTasks.remove().run();

        assertThat(frames).hasSize(1);
        assertThat(frames.getFirst().path("data").path("dutyStatus").asText()).isEqualTo("OFF_DUTY");
    }

    @Test
    void concurrentProducersAndPerKeyDrainPreserveAllFinalCoordinates() throws Exception {
        connectAdmin();
        int operators = 50;
        var start = new CountDownLatch(1);
        var finished = new CountDownLatch(operators);
        try (var producers = Executors.newFixedThreadPool(operators)) {
            var tasks = new ArrayList<java.util.concurrent.Future<?>>();
            for (int i = 0; i < operators; i++) {
                long id = i;
                tasks.add(producers.submit(() -> {
                    start.await();
                    try {
                        for (int update = 0; update <= 100; update++) {
                            batcher.record(id, update / 10.0, 29.9, TIME.plusMillis(update), "AVAILABLE");
                        }
                    } finally {
                        finished.countDown();
                    }
                    return null;
                }));
            }
            start.countDown();
            do {
                batcher.flushOnAdminLane();
            } while (!finished.await(1, TimeUnit.MILLISECONDS));
            for (var task : tasks) {
                task.get(5, TimeUnit.SECONDS);
            }
        }
        batcher.flushOnAdminLane();

        Map<Long, Double> lastLatitudes = new HashMap<>();
        frames.forEach(frame -> frame.path("data").path("updates").forEach(update -> {
            assertThat(update.size()).isEqualTo(4);
            lastLatitudes.put(update.path("operatorId").asLong(), update.path("lat").asDouble());
        }));
        assertThat(lastLatitudes.values()).hasSize(operators).containsOnly(10.0);
    }

    @Test
    void dropsStaleAndSameMillisecondAvailableAfterOnMissionOrOffDuty() {
        connectAdmin();
        publisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(1, "ON_MISSION", null, null, 7L, TIME));
        publisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(1, "AVAILABLE", null, null, null, TIME.minusMillis(1)));
        publisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(1, "AVAILABLE", null, null, null, TIME));
        publisher.publishOperatorOffDuty(2, TIME);
        publisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(2, "AVAILABLE", null, null, null, TIME));
        publisher.publishOperatorStatusChanged(new OperatorStatusChangedPayload(1, "AVAILABLE", null, null, null, TIME.plusMillis(1)));
        while (!adminTasks.isEmpty()) {
            adminTasks.remove().run();
        }
        assertThat(frames).extracting(frame -> frame.path("data").path("dutyStatus").asText())
                .containsExactly("ON_MISSION", "OFF_DUTY", "AVAILABLE");
    }

    private void connectAdmin() {
        var socket = socket();
        socket.receiveSynchronously(frame -> {
            try {
                frames.add(mapper.readTree(frame));
            } catch (JsonProcessingException ex) {
                throw new AssertionError(ex);
            }
        });
        registry.register(socket.raw(), user("ADMIN", 1)).orElseThrow();
    }
}
