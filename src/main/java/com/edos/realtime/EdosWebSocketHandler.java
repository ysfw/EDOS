package com.edos.realtime;

import com.edos.common.constants.Roles;
import com.edos.realtime.contract.ConnectedPayload;
import com.edos.realtime.contract.WsEnvelope;
import com.edos.realtime.contract.WsEventTypes;
import com.edos.security.AuthUser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.SmartLifecycle;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.PongMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.time.Instant;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

@Slf4j
@Component
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class EdosWebSocketHandler extends TextWebSocketHandler implements SmartLifecycle {
    private static final String MANAGED_SESSION = ManagedSession.class.getName();

    private final WsSessionRegistry registry;
    private final OperatorRecoveryQuery recoveryQuery;
    private final ObjectMapper mapper;
    private final MeterRegistry meters;
    private final Executor operatorHydrationExecutor;
    private volatile boolean running;
    private CompletableFuture<Void> shutdown = CompletableFuture.completedFuture(null);

    public EdosWebSocketHandler(WsSessionRegistry registry, OperatorRecoveryQuery recoveryQuery,
                                ObjectMapper mapper, MeterRegistry meters,
                                @Qualifier("operatorHydrationExecutor") Executor operatorHydrationExecutor) {
        this.registry = registry;
        this.recoveryQuery = recoveryQuery;
        this.mapper = mapper;
        this.meters = meters;
        this.operatorHydrationExecutor = operatorHydrationExecutor;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException {
        if (!(session.getPrincipal() instanceof Authentication auth && auth.getPrincipal() instanceof AuthUser user)) {
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        ManagedSession managed;
        synchronized (this) {
            if (!running) {
                session.close(CloseStatus.GOING_AWAY);
                return;
            }
            managed = registry.register(session, user, true).orElse(null);
        }
        if (managed == null) {
            return;
        }
        session.getAttributes().put(MANAGED_SESSION, managed);
        try {
            managed.enqueueWelcome(encode(WsEventTypes.CONNECTED, new ConnectedPayload(user.userId(), user.role())));
        } catch (JsonProcessingException | RuntimeException ex) {
            log.warn("Could not welcome WebSocket session {}", session.getId(), ex);
            registry.unregister(managed);
            managed.closeAsync(CloseStatus.SERVER_ERROR);
            return;
        }

        if (Roles.OPERATOR.equals(user.role())) {
            try {
                operatorHydrationExecutor.execute(() -> hydrate(managed));
            } catch (RejectedExecutionException ex) {
                registry.unregister(managed);
                managed.closeAsync(CloseStatus.SERVICE_OVERLOAD);
            }
        }
    }

    private void hydrate(ManagedSession session) {
        if (!session.isOpen()) {
            return;
        }
        try {
            var activeAssignment = recoveryQuery.findActiveAssignment(session.user().userId());
            if (activeAssignment.isPresent()) {
                var assignment = activeAssignment.get();
                if (session.isOpen() && assignment.assignmentId() > session.lastLiveAssignmentId()
                        && session.enqueueHydratedAssignment(assignment.assignmentId(),
                        encode(WsEventTypes.ASSIGNMENT_PUSHED, assignment))) {
                    meters.counter("ws.hydration.assignment_pushed.total").increment();
                }
            }
        } catch (JsonProcessingException | RuntimeException ex) {
            log.warn("WebSocket assignment recovery failed for operator {}", session.user().userId(), ex);
            registry.unregister(session);
            session.closeAsync(CloseStatus.SERVER_ERROR);
        }
    }

    private TextMessage encode(String type, Object event) throws JsonProcessingException {
        return new TextMessage(mapper.writeValueAsString(new WsEnvelope<>(1, type, Instant.now(), event)));
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        log.debug("Ignored inbound WebSocket text from session {}", session.getId());
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession session, org.springframework.web.socket.BinaryMessage message) {
        log.debug("Ignored inbound WebSocket binary data from session {}", session.getId());
    }

    @Override
    protected void handlePongMessage(WebSocketSession session, PongMessage message) {
        if (session.getAttributes().get(MANAGED_SESSION) instanceof ManagedSession managed) {
            managed.recordPong();
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        unregister(session);
        log.debug("WebSocket session {} closed with code {}", session.getId(), status.getCode());
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        if (session.getAttributes().get(MANAGED_SESSION) instanceof ManagedSession managed) {
            registry.unregister(managed);
            managed.closeAsync(CloseStatus.SERVER_ERROR);
        }
        log.debug("WebSocket transport error on session {}", session.getId());
    }

    private void unregister(WebSocketSession session) {
        if (session.getAttributes().get(MANAGED_SESSION) instanceof ManagedSession managed) {
            registry.unregister(managed);
        }
    }

    @Override
    public synchronized void start() {
        running = true;
    }

    @Override
    public synchronized void stop() {
        if (running) {
            running = false;
            shutdown = registry.closeAllGracefully();
        }
    }

    @Override
    public synchronized void stop(Runnable callback) {
        stop();
        shutdown.whenComplete((ignored, failure) -> callback.run());
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    @Override
    public int getPhase() {
        return DEFAULT_PHASE;
    }
}
