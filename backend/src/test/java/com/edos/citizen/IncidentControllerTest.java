package com.edos.citizen;

import io.micrometer.core.instrument.MeterRegistry;
import com.edos.citizen.dto.IncidentResponse;
import com.edos.common.exception.GlobalExceptionHandler;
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

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(IncidentController.class)
@Import({SecurityConfig.class, JwtAuthFilter.class, JwtService.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = "app.jwt.secret=test-secret-key-at-least-32-characters-long")
class IncidentControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private MeterRegistry meterRegistry;

    @MockitoBean
    private IncidentService incidentService;

    @Test
    void reportRequiresAuth() throws Exception {
        mockMvc.perform(post("/api/incidents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9,\"severity\":3,\"description\":\"Collision\"}"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(incidentService);
    }

    @Test
    void reportRejectsMissingLat() throws Exception {
        String citizenToken = jwtService.generateToken(1L, "cit@edos.eg", "CITIZEN");

        mockMvc.perform(post("/api/incidents")
                        .header("Authorization", "Bearer " + citizenToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lon\":29.9,\"severity\":3,\"description\":\"Collision\"}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(incidentService);
    }

    @Test
    void reportRequiresCitizenRole() throws Exception {
        String operatorToken = jwtService.generateToken(2L, "op@edos.eg", "OPERATOR");

        mockMvc.perform(post("/api/incidents")
                        .header("Authorization", "Bearer " + operatorToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9,\"severity\":3,\"description\":\"Collision\"}"))
                .andExpect(status().isForbidden());

        verifyNoInteractions(incidentService);
    }

    @Test
    void reportValidatesSeverityRange() throws Exception {
        String citizenToken = jwtService.generateToken(1L, "cit@edos.eg", "CITIZEN");

        mockMvc.perform(post("/api/incidents")
                        .header("Authorization", "Bearer " + citizenToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9,\"severity\":9,\"description\":\"Collision\"}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(incidentService);
    }

    @Test
    void reportCreatesIncidentForCitizen() throws Exception {
        String citizenToken = jwtService.generateToken(1L, "cit@edos.eg", "CITIZEN");
        when(incidentService.report(eq(1L), any())).thenReturn(
                new IncidentResponse(10L, 1L, 31.2, 29.9, 3, "Collision", "PENDING", null, null, null, null, null)
        );

        mockMvc.perform(post("/api/incidents")
                        .header("Authorization", "Bearer " + citizenToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"lat\":31.2,\"lon\":29.9,\"severity\":3,\"description\":\"Collision\"}"))
                .andExpect(status().isCreated());
    }
}
