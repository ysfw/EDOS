package com.edos.realtime;

import com.edos.security.JwtService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("mysql-integration")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "app.jwt.secret=" + WebSocketIntegrationTest.SECRET)
class WebSocketMysqlIntegrationTest {
    @LocalServerPort
    private int port;
    @Autowired
    private JwtService jwt;
    @Autowired
    private ObjectMapper mapper;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private WsSessionRegistry registry;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    @Test
    void reportDispatchArriveAndResolveReachTheCorrectSocketsAndCleanUp() throws Exception {
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM incidents WHERE status = 'PENDING'", Long.class))
                .as("pending incidents in the integration test database").isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM operators WHERE duty_status = 'AVAILABLE'", Long.class))
                .as("available operators in the integration test database").isZero();
        String runId = UUID.randomUUID().toString();
        var sockets = new ArrayList<WebSocket>();
        List<Long> users = new ArrayList<>();
        long citizen = 0;
        try {
            citizen = register("CITIZEN", runId, users);
            long operator = register("OPERATOR", runId, users);
            long admin = register("ADMIN", runId, users);

            var operatorFrames = connect(sockets, operator, "OPERATOR", runId);
            var citizenFrames = connect(sockets, citizen, "CITIZEN", runId);
            var adminFrames = connect(sockets, admin, "ADMIN", runId);

            JsonNode duty = post("/api/operators/duty/on", operator, "OPERATOR", runId,
                    "{\"lat\":31.2,\"lon\":29.9}", 200);
            assertThat(duty.path("dutyStatus").asText()).isEqualTo("AVAILABLE");
            expect(adminFrames, "operator_status_changed", data -> data.path("dutyStatus").asText().equals("AVAILABLE"));

            JsonNode report = post("/api/incidents", citizen, "CITIZEN", runId,
                    "{\"lat\":31.201,\"lon\":29.901,\"severity\":5,\"description\":\"MySQL lifecycle test\"}", 201);
            long incidentId = report.path("incidentId").asLong();
            assertThat(report.path("status").asText()).isEqualTo("PENDING");
            expect(adminFrames, "incident_created", data -> data.path("incidentId").asLong() == incidentId);

            JsonNode assignment = expect(operatorFrames, "assignment_pushed", data -> data.path("incidentId").asLong() == incidentId);
            assertThat(assignment.path("status").asText()).isEqualTo("ASSIGNED");
            assertThat(assignment.path("dispatchDistanceM").isNumber()).isTrue();
            long assignmentId = assignment.path("assignmentId").asLong();
            assertIncidentUpdate(citizenFrames, incidentId, "ASSIGNED");
            assertIncidentUpdate(adminFrames, incidentId, "ASSIGNED");
            expect(adminFrames, "operator_status_changed", data -> data.path("activeIncidentId").asLong() == incidentId);

            String endpoint = "/api/operators/assignments/" + assignmentId;
            assertThat(post(endpoint + "/arrive", operator, "OPERATOR", runId, "", 200)
                    .path("incidentStatus").asText()).isEqualTo("ARRIVED");
            assertIncidentUpdate(citizenFrames, incidentId, "ARRIVED");
            assertIncidentUpdate(adminFrames, incidentId, "ARRIVED");

            assertThat(post(endpoint + "/resolve", operator, "OPERATOR", runId, "", 200)
                    .path("incidentStatus").asText()).isEqualTo("RESOLVED");
            assertIncidentUpdate(citizenFrames, incidentId, "RESOLVED");
            assertIncidentUpdate(adminFrames, incidentId, "RESOLVED");
            expect(adminFrames, "operator_status_changed", data -> data.path("dutyStatus").asText().equals("AVAILABLE"));

            assertThat(post("/api/operators/duty/off", operator, "OPERATOR", runId, "", 200)
                    .path("dutyStatus").asText()).isEqualTo("OFF_DUTY");
            expect(adminFrames, "operator_status_changed", data -> data.path("dutyStatus").asText().equals("OFF_DUTY"));

            for (WebSocket socket : sockets) {
                socket.sendClose(WebSocket.NORMAL_CLOSURE, "Test complete").get(5, TimeUnit.SECONDS);
            }
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while ((registry.getOperator(operator) != null || registry.getCitizen(citizen) != null || registry.hasAdmins())
                    && System.nanoTime() < deadline) {
                Thread.sleep(10);
            }
            assertThat(registry.getOperator(operator)).isNull();
            assertThat(registry.getCitizen(citizen)).isNull();
            assertThat(registry.hasAdmins()).isFalse();
        } finally {
            sockets.forEach(WebSocket::abort);
            if (citizen != 0) {
                jdbc.update("DELETE FROM assignments WHERE incident_id IN (SELECT incident_id FROM incidents WHERE citizen_id = ?)",
                        citizen);
                jdbc.update("DELETE FROM incidents WHERE citizen_id = ?", citizen);
            }
            for (long user : users) {
                jdbc.update("DELETE FROM operator_current_locations WHERE operator_id = ?", user);
                jdbc.update("DELETE FROM operators WHERE operator_id = ?", user);
                jdbc.update("DELETE FROM citizens WHERE citizen_id = ?", user);
                jdbc.update("DELETE FROM users WHERE user_id = ?", user);
            }
        }
    }

    private long register(String role, String runId, List<Long> users) {
        String email = email(role, runId);
        if ("ADMIN".equals(role)) {
            jdbc.update("INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'ADMIN')",
                    "WebSocket test admin", email, "unused");
        } else {
            jdbc.queryForList("CALL sp_register_user(?, ?, ?, ?)", "WebSocket test " + role, email, "unused", role);
        }
        long id = jdbc.queryForObject("SELECT user_id FROM users WHERE email = ?", Long.class, email);
        users.add(id);
        return id;
    }

    private WebSocketIntegrationTest.Frames connect(List<WebSocket> sockets, long id, String role, String runId)
            throws Exception {
        var frames = new WebSocketIntegrationTest.Frames(mapper);
        sockets.add(client.newWebSocketBuilder().header("Authorization", "Bearer " + token(id, role, runId))
                .buildAsync(URI.create("ws://localhost:" + port + "/ws"), frames).get(5, TimeUnit.SECONDS));
        expect(frames, "connected", data -> data.path("userId").asLong() == id);
        return frames;
    }

    private JsonNode post(String path, long id, String role, String runId, String body, int expectedStatus)
            throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                .timeout(Duration.ofSeconds(5)).header("Authorization", "Bearer " + token(id, role, runId))
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body)).build();
        var response = client.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).as("POST %s response %s", path, response.body()).isEqualTo(expectedStatus);
        return mapper.readTree(response.body());
    }

    private void assertIncidentUpdate(WebSocketIntegrationTest.Frames frames, long incidentId, String status)
            throws Exception {
        JsonNode data = expect(frames, "incident_updated", payload -> payload.path("incidentId").asLong() == incidentId);
        assertThat(data.path("status").asText()).isEqualTo(status);
        assertThat(data.path("severity").asInt()).isEqualTo(5);
        assertThat(data.path("lat").asDouble()).isEqualTo(31.201);
    }

    private JsonNode expect(WebSocketIntegrationTest.Frames frames, String type, Predicate<JsonNode> predicate)
            throws Exception {
        for (int i = 0; i < 10; i++) {
            JsonNode frame = frames.next();
            JsonNode data = frame.path("data");
            if (frame.path("type").asText().equals(type) && predicate.test(data)) {
                return data;
            }
        }
        throw new AssertionError("Expected WebSocket event " + type);
    }

    private String token(long id, String role, String runId) {
        return jwt.generateToken(id, email(role, runId), role);
    }

    private String email(String role, String runId) {
        return role.toLowerCase() + "-" + runId + "@example.test";
    }
}
