package com.edos.realtime;

import com.edos.security.JwtService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@AutoConfigureMockMvc
@SpringBootTest(properties = {
        "app.ws.enabled=false",
        "app.jwt.secret=test-secret-key-at-least-32-bytes-long!",
        "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration"
})
class WebSocketDisabledBootTest {
    @MockitoBean
    private JdbcTemplate jdbc;
    @Autowired
    private RealtimeEventPublisher publisher;
    @Autowired
    private ApplicationContext context;
    @Autowired
    private MockMvc mvc;
    @Autowired
    private JwtService jwt;

    @Test
    void authenticatedUpgradeReturnsNotFoundWhenWebsocketIsDisabled() throws Exception {
        String token = jwt.generateToken(1, "operator@example.test", "OPERATOR");
        mvc.perform(get("/ws").servletPath("/ws")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                        .header(HttpHeaders.CONNECTION, "Upgrade")
                        .header(HttpHeaders.UPGRADE, "websocket")
                        .header("Sec-WebSocket-Version", "13")
                        .header("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ=="))
                .andExpect(status().isNotFound());
    }

    @Test
    void usesNoOpPublisherWithDispatchStillEnabled() {
        assertThat(publisher).isInstanceOf(NoOpRealtimeEventPublisher.class);
        assertThat(context.getBeansOfType(EdosWebSocketHandler.class)).isEmpty();
        assertThat(context.getBeansOfType(OperatorRecoveryQuery.class)).isEmpty();
        assertThat(context.containsBean("adminOutboundExecutor")).isFalse();
        assertThat(context.containsBean("operatorHydrationExecutor")).isFalse();
        assertThat(context.containsBean("pingExecutor")).isFalse();
        assertThat(context.containsBean("dispatchDrainExecutor")).isTrue();
    }
}
