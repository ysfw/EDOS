package com.edos.realtime;

import com.edos.common.constants.Roles;
import com.edos.realtime.contract.WsCloseCodes;
import com.edos.security.AuthUser;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.stream.Stream;

@Slf4j
@Component
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class WsSessionRegistry {
    private final ConcurrentHashMap<Long, ManagedSession> operatorSessions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Long, ManagedSession> citizenSessions = new ConcurrentHashMap<>();
    private final Set<ManagedSession> adminSessions = ConcurrentHashMap.newKeySet();
    private final Object adminLock = new Object();
    private final Executor pingExecutor;
    private final MeterRegistry meters;
    private final long pongTimeoutMs;
    private final int maxAdminSessions;
    private final long operatorSendTimeoutMs;
    private final int operatorMailboxCapacity;
    private final long adminSendTimeoutMs;
    private final int adminMailboxCapacity;

    public WsSessionRegistry(
            @Qualifier("pingExecutor") Executor pingExecutor, MeterRegistry meters,
            @Value("${app.ws.pong-timeout-ms:60000}") long pongTimeoutMs,
            @Value("${app.ws.max-admin-sessions:20}") int maxAdminSessions,
            @Value("${app.ws.operator-send-timeout-ms:2000}") long operatorSendTimeoutMs,
            @Value("${app.ws.operator-mailbox-capacity:64}") int operatorMailboxCapacity,
            @Value("${app.ws.admin-send-timeout-ms:5000}") long adminSendTimeoutMs,
            @Value("${app.ws.admin-mailbox-capacity:256}") int adminMailboxCapacity) {
        this.pingExecutor = pingExecutor;
        this.meters = meters;
        this.pongTimeoutMs = pongTimeoutMs;
        this.maxAdminSessions = maxAdminSessions;
        this.operatorSendTimeoutMs = operatorSendTimeoutMs;
        this.operatorMailboxCapacity = operatorMailboxCapacity;
        this.adminSendTimeoutMs = adminSendTimeoutMs;
        this.adminMailboxCapacity = adminMailboxCapacity;
        registerGauge(Roles.OPERATOR, operatorSessions.values());
        registerGauge(Roles.ADMIN, adminSessions);
        registerGauge(Roles.CITIZEN, citizenSessions.values());
    }

    private void registerGauge(String role, java.util.Collection<ManagedSession> sessions) {
        Gauge.builder("ws.sessions.active", sessions, java.util.Collection::size)
                .tag("role", role).strongReference(true).register(meters);
    }

    Optional<ManagedSession> register(WebSocketSession raw, AuthUser user) {
        return register(raw, user, false);
    }

    Optional<ManagedSession> register(WebSocketSession raw, AuthUser user, boolean awaitWelcome) {
        if (Roles.ADMIN.equals(user.role())) {
            synchronized (adminLock) {
                if (adminSessions.size() >= maxAdminSessions) {
                    pingExecutor.execute(() -> closeOverloaded(raw));
                    return Optional.empty();
                }
                var managed = new ManagedSession(raw, user, adminMailboxCapacity, adminSendTimeoutMs,
                        pingExecutor, this::slowConsumer, awaitWelcome);
                adminSessions.add(managed);
                return Optional.of(managed);
            }
        }
        var managed = new ManagedSession(raw, user, operatorMailboxCapacity, operatorSendTimeoutMs,
                pingExecutor, this::slowConsumer, awaitWelcome);
        var sessions = Roles.OPERATOR.equals(user.role()) ? operatorSessions : citizenSessions;
        ManagedSession previous = sessions.put(user.userId(), managed);
        if (previous != null) {
            previous.closeAsync(new CloseStatus(WsCloseCodes.SUPERSEDED, "Superseded"));
            meters.counter("ws.sessions.evicted.total").increment();
        }
        return Optional.of(managed);
    }

    private void closeOverloaded(WebSocketSession raw) {
        try {
            raw.close(CloseStatus.SERVICE_OVERLOAD);
        } catch (IOException | IllegalStateException ex) {
            log.debug("Could not close excess Admin session {}", raw.getId(), ex);
        }
    }

    private void slowConsumer(ManagedSession session) {
        meters.counter("ws.sessions.slow_consumer_closed.total").increment();
        unregister(session);
    }

    void unregister(ManagedSession closing) {
        AuthUser user = closing.user();
        switch (user.role()) {
            case Roles.OPERATOR -> operatorSessions.remove(user.userId(), closing);
            case Roles.CITIZEN -> citizenSessions.remove(user.userId(), closing);
            case Roles.ADMIN -> adminSessions.remove(closing);
            default -> throw new IllegalArgumentException("Unknown session role");
        }
    }

    boolean hasAdmins() {
        return !adminSessions.isEmpty();
    }

    Iterable<ManagedSession> adminSessions() {
        return adminSessions;
    }

    ManagedSession getOperator(long operatorId) {
        return operatorSessions.get(operatorId);
    }

    ManagedSession getCitizen(long citizenId) {
        return citizenSessions.get(citizenId);
    }

    @Scheduled(fixedDelayString = "${app.ws.ping-interval-ms:25000}")
    void sweepHeartbeats() {
        long now = System.currentTimeMillis();
        allSessions().forEach(session -> {
            if (now - session.lastPongAtMs() > pongTimeoutMs) {
                unregister(session);
                session.closeAsync(CloseStatus.SESSION_NOT_RELIABLE);
            } else {
                pingExecutor.execute(session::sendPing);
            }
        });
    }

    CompletableFuture<Void> closeAllGracefully() {
        return CompletableFuture.allOf(allSessions()
                .map(session -> session.closeAsync(CloseStatus.GOING_AWAY))
                .toArray(CompletableFuture<?>[]::new));
    }

    private Stream<ManagedSession> allSessions() {
        return Stream.concat(Stream.concat(operatorSessions.values().stream(), citizenSessions.values().stream()),
                adminSessions.stream());
    }
}
