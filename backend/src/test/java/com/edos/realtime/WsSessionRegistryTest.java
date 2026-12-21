package com.edos.realtime;

import com.edos.security.AuthUser;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.websocket.RemoteEndpoint;
import jakarta.websocket.SendHandler;
import jakarta.websocket.SendResult;
import jakarta.websocket.Session;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.SmartLifecycle;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.adapter.standard.StandardWebSocketSession;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WsSessionRegistryTest {
    private final Queue<Runnable> pingTasks = new ArrayDeque<>();
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final WsSessionRegistry registry = registry(pingTasks::add, meters, 60_000);

    @ParameterizedTest
    @ValueSource(strings = {"OPERATOR", "CITIZEN"})
    void supersedingClosesPriorSessionAndItsCloseCallbackDoesNotRemoveNewSession(String role) throws Exception {
        var old = socket();
        var first = registry.register(old.raw(), user(role, 1)).orElseThrow();
        var newer = socket();
        var second = registry.register(newer.raw(), user(role, 1)).orElseThrow();
        assertThat(old.properties()).containsEntry("org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT", 2000L);
        verify(old.async()).setSendTimeout(2000L);
        verify(old.raw(), never()).close(any(CloseStatus.class));
        pingTasks.remove().run();
        verify(old.raw()).close(new CloseStatus(4001, "Superseded"));
        registry.unregister(first);

        assertThat(role.equals("OPERATOR") ? registry.getOperator(1) : registry.getCitizen(1)).isSameAs(second);
        assertThat(meters.get("ws.sessions.evicted.total").counter().count()).isEqualTo(1);
        assertThat(meters.get("ws.sessions.active").tag("role", role).gauge().value()).isEqualTo(1);
    }

    @Test
    void twentyFirstAdminClosesWithServiceOverload() throws Exception {
        for (int i = 1; i <= 20; i++) {
            assertThat(registry.register(socket().raw(), user("ADMIN", i))).isPresent();
        }
        var excess = socket();
        assertThat(registry.register(excess.raw(), user("ADMIN", 21))).isEmpty();
        pingTasks.remove().run();
        verify(excess.raw()).close(CloseStatus.SERVICE_OVERLOAD);
        assertThat(meters.get("ws.sessions.active").tag("role", "ADMIN").gauge().value()).isEqualTo(20);
    }

    @Test
    void overflowUnregistersImmediatelyAndDoesNotDelayHealthySession() throws Exception {
        var slow = socket();
        var managed = registry.register(slow.raw(), user("OPERATOR", 1)).orElseThrow();
        var healthy = socket();
        healthy.receiveSynchronously(ignored -> {});
        var other = registry.register(healthy.raw(), user("OPERATOR", 2)).orElseThrow();
        for (int i = 0; i <= 64; i++) {
            assertThat(managed.enqueue(new TextMessage("queued"))).isTrue();
        }

        assertThat(managed.enqueue(new TextMessage("overflow"))).isFalse();
        assertThat(registry.getOperator(1)).isNull();
        assertThat(other.enqueue(new TextMessage("healthy"))).isTrue();
        verify(healthy.async()).sendText(eq("healthy"), any(SendHandler.class));
        assertThat(meters.get("ws.sessions.slow_consumer_closed.total").counter().count()).isEqualTo(1);
        var callback = org.mockito.ArgumentCaptor.forClass(SendHandler.class);
        verify(slow.async()).sendText(eq("queued"), callback.capture());
        callback.getValue().onResult(new SendResult(new IllegalStateException("send failure")));
        assertThat(pingTasks).hasSize(1);
        pingTasks.remove().run();
        verify(slow.raw()).close(new CloseStatus(4002, "Slow consumer"));
    }

    @Test
    void synchronousCompletionsDrainQueuedFramesInFifoOrder() {
        var socket = socket();
        Queue<String> frames = new ArrayDeque<>();
        socket.receiveSynchronously(frames::add);
        var managed = registry.register(socket.raw(), user("OPERATOR", 1), true).orElseThrow();
        for (int i = 0; i < 64; i++) {
            assertThat(managed.enqueue(new TextMessage("frame " + i))).isTrue();
        }
        managed.enqueueWelcome(new TextMessage("connected"));
        assertThat(frames.remove()).isEqualTo("connected");
        for (int i = 0; i < 64; i++) {
            assertThat(frames.remove()).isEqualTo("frame " + i);
        }
        assertThat(frames).isEmpty();
    }

    @Test
    void heartbeatClosesStaleSessionsOffSchedulerThread() throws Exception {
        var staleRegistry = registry(pingTasks::add, new SimpleMeterRegistry(), 0);
        var stale = socket();
        var managed = staleRegistry.register(stale.raw(), user("CITIZEN", 1)).orElseThrow();
        while (System.currentTimeMillis() <= managed.lastPongAtMs()) {
            Thread.onSpinWait();
        }
        staleRegistry.sweepHeartbeats();
        assertThat(staleRegistry.getCitizen(1)).isNull();
        verify(stale.raw(), never()).close(any(CloseStatus.class));
        pingTasks.remove().run();
        verify(stale.raw()).close(CloseStatus.SESSION_NOT_RELIABLE);
    }

    @Test
    void lifecycleStopClosesWithGoingAwayBeforeInvokingCompletion() throws Exception {
        var socket = socket();
        var handler = new EdosWebSocketHandler(registry, mock(OperatorRecoveryQuery.class),
                new ObjectMapper(), meters, Runnable::run);
        handler.start();
        registry.register(socket.raw(), user("CITIZEN", 1)).orElseThrow();
        Runnable completion = mock(Runnable.class);

        assertThat(handler.getPhase()).isEqualTo(SmartLifecycle.DEFAULT_PHASE);
        handler.stop(completion);
        assertThat(handler.isRunning()).isFalse();
        verifyNoInteractions(completion);
        pingTasks.remove().run();
        var order = inOrder(socket.raw(), completion);
        order.verify(socket.raw()).close(CloseStatus.GOING_AWAY);
        order.verify(completion).run();
    }

    static WsSessionRegistry registry(Executor executor, SimpleMeterRegistry meters, long pongTimeout) {
        return new WsSessionRegistry(executor, meters, pongTimeout, 20, 2000, 64, 5000, 256);
    }

    static AuthUser user(String role, long id) {
        return new AuthUser(id, role.toLowerCase() + "@example.com", role);
    }

    static MockSocket socket() {
        var raw = mock(StandardWebSocketSession.class);
        var nativeSession = mock(Session.class);
        var async = mock(RemoteEndpoint.Async.class);
        var properties = new HashMap<String, Object>();
        when(raw.getNativeSession()).thenReturn(nativeSession);
        when(raw.isOpen()).thenReturn(true);
        when(nativeSession.getAsyncRemote()).thenReturn(async);
        when(nativeSession.getUserProperties()).thenReturn(properties);
        return new MockSocket(raw, async, properties);
    }

    record MockSocket(StandardWebSocketSession raw, RemoteEndpoint.Async async, Map<String, Object> properties) {
        void receiveSynchronously(Consumer<String> receiver) {
            doAnswer(call -> {
                receiver.accept(call.getArgument(0));
                call.<SendHandler>getArgument(1).onResult(new SendResult());
                return null;
            }).when(async).sendText(anyString(), any(SendHandler.class));
        }
    }
}
