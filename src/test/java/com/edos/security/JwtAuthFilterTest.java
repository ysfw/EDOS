package com.edos.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class JwtAuthFilterTest {
    private static final String SECRET = "test-secret-key-at-least-32-bytes-long!";
    private final JwtService jwt = new JwtService(SECRET, 60_000);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final JwtAuthFilter filter = new JwtAuthFilter(jwt, meters);
    private final String validToken = jwt.generateToken(1, "citizen@example.com", "CITIZEN");

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void queryTokenAuthenticatesOnlyOnWebsocketPath() throws Exception {
        assertThat(filter("/api/incidents/mine", null, validToken)).isEqualTo(200);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertThat(filter("/ws", null, validToken)).isEqualTo(200);
        assertThat(SecurityContextHolder.getContext().getAuthentication().getPrincipal())
                .isEqualTo(new AuthUser(1, "citizen@example.com", "CITIZEN"));
    }

    @Test
    void authorizationHeaderTakesPrecedence() throws Exception {
        assertThat(filter("/ws", "Bearer " + validToken, "invalid")).isEqualTo(200);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNotNull();
        assertThat(filter("/ws", "Basic invalid", validToken)).isEqualTo(401);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertRejections("invalid_jwt");
    }

    @Test
    void missingExpiredAndInvalidTokensHaveDistinctMetrics() throws Exception {
        String expired = JWT.create().withExpiresAt(Instant.now().minusSeconds(60))
                .sign(Algorithm.HMAC256(SECRET));
        assertThat(filter("/ws", null, null)).isEqualTo(401);
        assertThat(filter("/ws", null, expired)).isEqualTo(401);
        assertThat(filter("/ws", null, "invalid")).isEqualTo(401);
        assertRejections("missing_token");
        assertRejections("expired_jwt");
        assertRejections("invalid_jwt");
    }

    private int filter(String path, String authorization, String queryToken) throws Exception {
        var request = new MockHttpServletRequest("GET", path);
        request.setServletPath(path);
        if (authorization != null) {
            request.addHeader(HttpHeaders.AUTHORIZATION, authorization);
        }
        if (queryToken != null) {
            request.setParameter("token", queryToken);
        }
        var response = new MockHttpServletResponse();
        filter.doFilter(request, response, new MockFilterChain());
        return response.getStatus();
    }

    private void assertRejections(String reason) {
        assertThat(meters.counter("ws.handshake.rejected.total", "reason", reason).count()).isEqualTo(1);
    }
}
