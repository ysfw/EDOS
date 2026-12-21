package com.edos.operator;

import io.micrometer.core.instrument.MeterRegistry;
import com.edos.common.constants.Roles;
import com.edos.common.exception.GlobalExceptionHandler;
import com.edos.operator.dto.AssignmentResponse;
import com.edos.operator.dto.OperatorDutyResponse;
import com.edos.security.JwtAuthFilter;
import com.edos.security.JwtService;
import com.edos.security.SecurityConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.util.NoSuchElementException;

import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(OperatorController.class)
@Import({SecurityConfig.class, JwtAuthFilter.class, JwtService.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = "app.jwt.secret=test-secret-key-at-least-32-characters-long")
class OperatorControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private MeterRegistry meterRegistry;

    @MockitoBean
    private OperatorService operatorService;

    @Test
    void getDutyStatusRequiresAuth() throws Exception {
        mockMvc.perform(get("/api/operators/duty"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(operatorService);
    }

    @Test
    void getDutyStatusRejectsCitizenAndAdminRoles() throws Exception {
        String citizenToken = jwtService.generateToken(1L, "cit@edos.eg", Roles.CITIZEN);
        String adminToken = jwtService.generateToken(9L, "admin@edos.eg", Roles.ADMIN);

        mockMvc.perform(get("/api/operators/duty")
                        .header("Authorization", "Bearer " + citizenToken))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/operators/duty")
                        .header("Authorization", "Bearer " + adminToken))
                .andExpect(status().isForbidden());

        verifyNoInteractions(operatorService);
    }

    @Test
    void getDutyStatusReturnsExpectedFieldsForOperator() throws Exception {
        String opToken = jwtService.generateToken(2L, "op@edos.eg", Roles.OPERATOR);
        Instant updatedAt = Instant.parse("2026-12-20T10:00:00Z");
        when(operatorService.getDutyStatus(2L)).thenReturn(
                new OperatorDutyResponse(2L, "AVAILABLE", 31.2, 29.9, updatedAt)
        );

        mockMvc.perform(get("/api/operators/duty")
                        .header("Authorization", "Bearer " + opToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.operatorId").value(2))
                .andExpect(jsonPath("$.dutyStatus").value("AVAILABLE"))
                .andExpect(jsonPath("$.latitude").value(31.2))
                .andExpect(jsonPath("$.longitude").value(29.9))
                .andExpect(jsonPath("$.updatedAt").value("2026-12-20T10:00:00Z"));
    }

    @Test
    void getDutyStatusAllowsNullLocationFields() throws Exception {
        String opToken = jwtService.generateToken(2L, "op@edos.eg", Roles.OPERATOR);
        when(operatorService.getDutyStatus(2L)).thenReturn(
                new OperatorDutyResponse(2L, "OFF_DUTY", null, null, null)
        );

        mockMvc.perform(get("/api/operators/duty")
                        .header("Authorization", "Bearer " + opToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.operatorId").value(2))
                .andExpect(jsonPath("$.dutyStatus").value("OFF_DUTY"))
                .andExpect(jsonPath("$.latitude").value(nullValue()))
                .andExpect(jsonPath("$.longitude").value(nullValue()))
                .andExpect(jsonPath("$.updatedAt").value(nullValue()));
    }

    @Test
    void getDutyStatusReturnsNotFoundWhenOperatorMissing() throws Exception {
        String opToken = jwtService.generateToken(2L, "op@edos.eg", Roles.OPERATOR);
        when(operatorService.getDutyStatus(2L)).thenThrow(new NoSuchElementException("Operator not found: 2"));

        mockMvc.perform(get("/api/operators/duty")
                        .header("Authorization", "Bearer " + opToken))
                .andExpect(status().isNotFound());
    }

    @Test
    void goOnDutyRequiresAuth() throws Exception {
        mockMvc.perform(post("/api/operators/duty/on")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9}"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(operatorService);
    }

    @Test
    void goOnDutyRejectsCitizenRole() throws Exception {
        String citizenToken = jwtService.generateToken(1L, "cit@edos.eg", Roles.CITIZEN);

        mockMvc.perform(post("/api/operators/duty/on")
                        .header("Authorization", "Bearer " + citizenToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9}"))
                .andExpect(status().isForbidden());

        verifyNoInteractions(operatorService);
    }

    @Test
    void updateLocationValidatesCoordinates() throws Exception {
        String opToken = jwtService.generateToken(2L, "op@edos.eg", Roles.OPERATOR);

        mockMvc.perform(put("/api/operators/location")
                        .header("Authorization", "Bearer " + opToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":95.0,\"lon\":29.9}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(operatorService);
    }

    @Test
    void goOnDutyAndResolveSucceedForOperator() throws Exception {
        String opToken = jwtService.generateToken(2L, "op@edos.eg", Roles.OPERATOR);
        when(operatorService.goOnDuty(eq(2L), any())).thenReturn(
                new OperatorDutyResponse(2L, "AVAILABLE", 31.2, 29.9, Instant.now())
        );
        when(operatorService.markResolved(55L, 2L)).thenReturn(
                new AssignmentResponse(55L, 101L, 2L, "RESOLVED", "AVAILABLE", Instant.now(), Instant.now(), Instant.now())
        );

        mockMvc.perform(post("/api/operators/duty/on")
                        .header("Authorization", "Bearer " + opToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9}"))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/operators/assignments/55/resolve")
                        .header("Authorization", "Bearer " + opToken))
                .andExpect(status().isOk());
    }
}
