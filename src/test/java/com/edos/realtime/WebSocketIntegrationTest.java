package com.edos.realtime;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.edos.realtime.contract.AssignmentPushedPayload;
import com.edos.security.JwtService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.when;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "app.jwt.secret=" + WebSocketIntegrationTest.SECRET,
        "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration"
})
class WebSocketIntegrationTest {
    static final String SECRET = "test-secret-key-at-least-32-bytes-long!";
    private static final Instant ASSIGNED = Instant.parse("2026-12-19T20:15:00Z");
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    @LocalServerPort
    private int port;
    @Autowired
    private JwtService jwt;
    @Autowired
    private ObjectMapper mapper;
    @Autowired
    private WsRealtimeEventPublisher publisher;
    @Autowired
    private MeterRegistry meters;
    @MockitoBean
    private JdbcTemplate jdbc;
    @MockitoBean
    private OperatorRecoveryQuery recovery;

    @Test
    void rejectsMissingInvalidAndExpiredTokensAndDoesNotAcceptQueryTokensOnRest() throws Exception {
        String expired = JWT.create().withExpiresAt(Instant.now().minusSeconds(60)).sign(Algorithm.HMAC256(SECRET));
        for (String suffix : List.of("", "?token=invalid", "?token=" + expired)) {
            CompletionException error = assertThrows(CompletionException.class, () ->
                    client.newWebSocketBuilder().buildAsync(wsUri(suffix), new Frames(mapper)).join());
            assertThat(error.getCause()).isInstanceOfSatisfying(WebSocketHandshakeException.class,
                    handshake -> assertThat(handshake.getResponse().statusCode()).isEqualTo(401));
        }

        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/incidents/mine?token="
                + token(42, "CITIZEN"))).GET().build();
        assertThat(client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode()).isEqualTo(401);
    }

    @Test
    void acceptsCrossOriginBrowserHandshakeAndSendsFourFieldEnvelope() throws Exception {
        var frames = new Frames(mapper);
        var socket = client.newWebSocketBuilder().header("Origin", "http://localhost:5173")
                .buildAsync(wsUri("?token=" + token(1, "ADMIN")), frames).get(5, TimeUnit.SECONDS);
        try {
            JsonNode connected = frames.next();
            List<String> fields = new ArrayList<>();
            connected.fieldNames().forEachRemaining(fields::add);
            assertThat(fields).containsExactlyInAnyOrder("v", "type", "timestamp", "data");
            assertThat(connected.path("v").asInt()).isEqualTo(1);
            assertThat(connected.path("type").asText()).isEqualTo("connected");
            assertThat(Instant.parse(connected.path("timestamp").asText())).isNotNull();
            assertThat(connected.path("data")).isEqualTo(mapper.readTree("""
                    {"userId":1,"role":"ADMIN"}
                    """));
        } finally {
            socket.abort();
        }
    }

    @Test
    void reconnectWithBearerRecoversArrivedAssignmentAndSupersedesOlderSocket() throws Exception {
        long operatorId = 12;
        when(recovery.findActiveAssignment(operatorId)).thenReturn(Optional.of(assignment(9, operatorId, "ARRIVED")));
        var firstFrames = new Frames(mapper);
        var secondFrames = new Frames(mapper);
        var first = connect(operatorId, firstFrames);
        try {
            assertThat(firstFrames.next().path("type").asText()).isEqualTo("connected");
            assertThat(firstFrames.next().path("type").asText()).isEqualTo("assignment_pushed");
            var second = connect(operatorId, secondFrames);
            try {
                assertThat(firstFrames.closed.get(5, TimeUnit.SECONDS)).isEqualTo(4001);
                assertThat(secondFrames.next().path("type").asText()).isEqualTo("connected");
                JsonNode recovered = secondFrames.next();
                assertThat(recovered.path("type").asText()).isEqualTo("assignment_pushed");
                assertThat(recovered.path("data").path("status").asText()).isEqualTo("ARRIVED");
                assertThat(recovered.path("data").path("arrivedAt").asText()).isEqualTo(ASSIGNED.plusSeconds(10).toString());
                assertThat(recovered.path("data").path("dispatchDistanceM").isNull()).isTrue();
            } finally {
                second.abort();
            }
        } finally {
            first.abort();
        }
    }

    @Test
    void dropsOlderHydrationWhenLiveAssignmentArrivesDuringRecovery() throws Exception {
        long operatorId = 13;
        var reading = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        when(recovery.findActiveAssignment(operatorId)).thenAnswer(call -> {
            reading.countDown();
            assertThat(release.await(5, TimeUnit.SECONDS)).isTrue();
            return Optional.of(assignment(9, operatorId, "ARRIVED"));
        });
        var frames = new Frames(mapper);
        var socket = connect(operatorId, frames);
        try {
            assertThat(frames.next().path("type").asText()).isEqualTo("connected");
            assertThat(reading.await(5, TimeUnit.SECONDS)).isTrue();
            double before = meters.counter("ws.hydration.assignment_pushed.total").count();
            publisher.publishAssignmentDispatched(assignment(10, operatorId, "ASSIGNED"), 99);
            assertThat(frames.next().path("data").path("assignmentId").asLong()).isEqualTo(10);
            release.countDown();
            assertThat(frames.received.poll(500, TimeUnit.MILLISECONDS)).isNull();
            assertThat(meters.counter("ws.hydration.assignment_pushed.total").count()).isEqualTo(before);
        } finally {
            release.countDown();
            socket.abort();
        }
    }

    private WebSocket connect(long operatorId, Frames frames) throws Exception {
        return client.newWebSocketBuilder().header("Authorization", "Bearer " + token(operatorId, "OPERATOR"))
                .buildAsync(wsUri(""), frames).get(5, TimeUnit.SECONDS);
    }

    private String token(long id, String role) {
        return jwt.generateToken(id, role.toLowerCase() + "@example.com", role);
    }

    private URI wsUri(String suffix) {
        return URI.create("ws://localhost:" + port + "/ws" + suffix);
    }

    private AssignmentPushedPayload assignment(long id, long operatorId, String status) {
        return new AssignmentPushedPayload(id, 101, operatorId, status, 4, "Collision",
                31.2, 29.9, ASSIGNED, "ARRIVED".equals(status) ? ASSIGNED.plusSeconds(10) : null, null);
    }

    static final class Frames implements WebSocket.Listener {
        private final ObjectMapper mapper;
        private final StringBuilder partial = new StringBuilder();
        private final BlockingQueue<String> received = new LinkedBlockingQueue<>();
        private final CompletableFuture<Integer> closed = new CompletableFuture<>();

        Frames(ObjectMapper mapper) {
            this.mapper = mapper;
        }

        @Override
        public CompletionStage<?> onText(WebSocket socket, CharSequence text, boolean last) {
            partial.append(text);
            if (last) {
                received.add(partial.toString());
                partial.setLength(0);
            }
            socket.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            closed.complete(statusCode);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            closed.completeExceptionally(error);
        }

        JsonNode next() throws Exception {
            String frame = received.poll(5, TimeUnit.SECONDS);
            assertThat(frame).as("next WebSocket frame").isNotNull();
            return mapper.readTree(frame);
        }
    }
}
