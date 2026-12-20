package com.edos.realtime;

import com.edos.realtime.contract.WsCloseCodes;
import com.edos.security.AuthUser;
import jakarta.websocket.RemoteEndpoint;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.adapter.standard.StandardWebSocketSession;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

@Slf4j
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class ManagedSession {
    private final WebSocketSession raw;
    private final RemoteEndpoint.Async asyncRemote;
    private final AuthUser user;
    private final ArrayBlockingQueue<TextMessage> mailbox;
    private final Executor closeAndPingExecutor;
    private final Consumer<ManagedSession> onSlowConsumer;
    private final AtomicBoolean sending = new AtomicBoolean();
    private final AtomicBoolean closed = new AtomicBoolean();
    private final AtomicLong lastPongAtMs = new AtomicLong(System.currentTimeMillis());
    private final AtomicLong lastLiveAssignmentId = new AtomicLong();
    private final Object pingLock = new Object();
    private final Object assignmentLock = new Object();
    private final CompletableFuture<Void> closeCompletion = new CompletableFuture<>();
    private volatile boolean ready;
    private volatile TextMessage welcome;

    ManagedSession(WebSocketSession raw, AuthUser user, int capacity, long sendTimeoutMs,
                   Executor closeAndPingExecutor, Consumer<ManagedSession> onSlowConsumer, boolean awaitWelcome) {
        this.raw = raw;
        this.user = user;
        this.mailbox = new ArrayBlockingQueue<>(capacity);
        this.closeAndPingExecutor = closeAndPingExecutor;
        this.onSlowConsumer = onSlowConsumer;
        this.ready = !awaitWelcome;
        var nativeSession = ((StandardWebSocketSession) raw).getNativeSession();
        this.asyncRemote = nativeSession.getAsyncRemote();
        asyncRemote.setSendTimeout(sendTimeoutMs);
        nativeSession.getUserProperties().put("org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT", sendTimeoutMs);
    }

    AuthUser user() {
        return user;
    }

    boolean isOpen() {
        return !closed.get() && raw.isOpen();
    }

    long lastPongAtMs() {
        return lastPongAtMs.get();
    }

    void recordPong() {
        lastPongAtMs.set(System.currentTimeMillis());
    }

    long lastLiveAssignmentId() {
        return lastLiveAssignmentId.get();
    }

    void recordLiveAssignmentId(long assignmentId) {
        lastLiveAssignmentId.accumulateAndGet(assignmentId, Math::max);
    }

    boolean enqueueLiveAssignment(long assignmentId, TextMessage frame) {
        synchronized (assignmentLock) {
            recordLiveAssignmentId(assignmentId);
            return enqueue(frame);
        }
    }

    boolean enqueueHydratedAssignment(long assignmentId, TextMessage frame) {
        synchronized (assignmentLock) {
            return isOpen() && assignmentId > lastLiveAssignmentId() && enqueue(frame);
        }
    }

    void enqueueWelcome(TextMessage frame) {
        welcome = frame;
        ready = true;
        drainLoop();
    }

    boolean enqueue(TextMessage frame) {
        if (closed.get()) {
            return false;
        }
        if (!mailbox.offer(frame)) {
            closeSlowConsumer();
            return false;
        }
        if (closed.get()) {
            mailbox.clear();
            return false;
        }
        drainLoop();
        return true;
    }

    private void drainLoop() {
        if (!ready || !sending.compareAndSet(false, true)) {
            return;
        }
        while (!closed.get()) {
            TextMessage frame = welcome;
            if (frame != null) {
                welcome = null;
            } else {
                frame = mailbox.poll();
            }
            if (frame == null) {
                sending.set(false);
                if (mailbox.isEmpty() || !sending.compareAndSet(false, true)) {
                    return;
                }
                continue;
            }

            // The second party to arrive owns continuation: the caller for an inline completion,
            // or the handler for a completion after sendText has returned.
            var returnedOrCompleted = new AtomicBoolean();
            try {
                asyncRemote.sendText(frame.getPayload(), result -> {
                    if (!result.isOK()) {
                        closeSlowConsumer();
                    }
                    if (returnedOrCompleted.getAndSet(true)) {
                        sending.set(false);
                        drainLoop();
                    }
                });
            } catch (RuntimeException ex) {
                closeSlowConsumer();
                break;
            }
            if (!returnedOrCompleted.getAndSet(true)) {
                return;
            }
        }
        sending.set(false);
    }

    void sendPing() {
        synchronized (pingLock) {
            if (!isOpen()) {
                return;
            }
            try {
                asyncRemote.sendPing(ByteBuffer.allocate(0));
            } catch (IOException | IllegalStateException ex) {
                closeAsync(CloseStatus.SESSION_NOT_RELIABLE);
            }
        }
    }

    private void closeSlowConsumer() {
        if (closed.compareAndSet(false, true)) {
            mailbox.clear();
            onSlowConsumer.accept(this);
            submitClose(new CloseStatus(WsCloseCodes.SLOW_CONSUMER, "Slow consumer"));
        }
    }

    CompletableFuture<Void> closeAsync(CloseStatus status) {
        if (closed.compareAndSet(false, true)) {
            mailbox.clear();
            submitClose(status);
        }
        return closeCompletion;
    }

    private void submitClose(CloseStatus status) {
        try {
            closeAndPingExecutor.execute(() -> {
                try {
                    raw.close(status);
                } catch (IOException | IllegalStateException ex) {
                    log.debug("WebSocket close failed for session {}", raw.getId(), ex);
                } finally {
                    closeCompletion.complete(null);
                }
            });
        } catch (RuntimeException ex) {
            closeCompletion.completeExceptionally(ex);
            log.debug("WebSocket close could not be scheduled for session {}", raw.getId(), ex);
        }
    }
}
