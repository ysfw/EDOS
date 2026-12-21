package com.edos.admin;

import io.micrometer.core.instrument.MeterRegistry;
import com.edos.admin.dto.AdminStatsResponse;
import com.edos.citizen.IncidentService;
import com.edos.common.exception.GlobalExceptionHandler;
import com.edos.security.JwtAuthFilter;
import com.edos.security.JwtService;
import com.edos.security.SecurityConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(AdminController.class)
@Import({SecurityConfig.class, JwtAuthFilter.class, JwtService.class, GlobalExceptionHandler.class})
@TestPropertySource(properties = "app.jwt.secret=test-secret-key-at-least-32-characters-long")
class AdminControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private MeterRegistry meterRegistry;

    @MockitoBean
    private IncidentService incidentService;

    @MockitoBean
    private AdminService adminService;

    @Test
    void incidentsRequireAuth() throws Exception {
        mockMvc.perform(get("/api/admin/incidents")).andExpect(status().isUnauthorized());
        verifyNoInteractions(incidentService);
    }

    @Test
    void incidentsRejectCitizen() throws Exception {
        String token = jwtService.generateToken(1L, "cit@edos.eg", "CITIZEN");
        mockMvc.perform(get("/api/admin/incidents").header("Authorization", "Bearer " + token))
                .andExpect(status().isForbidden());
        verifyNoInteractions(incidentService);
    }

    @Test
    void operatorsRejectOperatorRole() throws Exception {
        String token = jwtService.generateToken(2L, "op@edos.eg", "OPERATOR");
        mockMvc.perform(get("/api/admin/operators").header("Authorization", "Bearer " + token))
                .andExpect(status().isForbidden());
        verifyNoInteractions(adminService);
    }

    @Test
    void adminCanListIncidents() throws Exception {
        String token = jwtService.generateToken(3L, "admin@edos.eg", "ADMIN");
        when(incidentService.listAll(null, null)).thenReturn(List.of());
        mockMvc.perform(get("/api/admin/incidents").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
    }

    @Test
    void adminCanListOperators() throws Exception {
        String token = jwtService.generateToken(3L, "admin@edos.eg", "ADMIN");
        when(adminService.listOperators("AVAILABLE")).thenReturn(List.of());
        mockMvc.perform(get("/api/admin/operators?status=AVAILABLE").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
    }

    @Test
    void statsRejectOperatorRole() throws Exception {
        String token = jwtService.generateToken(2L, "op@edos.eg", "OPERATOR");
        mockMvc.perform(get("/api/admin/stats").header("Authorization", "Bearer " + token))
                .andExpect(status().isForbidden());
        verifyNoInteractions(adminService);
    }

    @Test
    void adminCanGetStats() throws Exception {
        String token = jwtService.generateToken(3L, "admin@edos.eg", "ADMIN");
        when(adminService.getStats(60)).thenReturn(
                new AdminStatsResponse(60, 100, 100.0, 18.5, 5.0, 40.0, 1.2, 10, 4, 5, 1, 55.56)
        );
        mockMvc.perform(get("/api/admin/stats").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
    }

    @Test
    void invalidStatusIsBadRequest() throws Exception {
        String token = jwtService.generateToken(3L, "admin@edos.eg", "ADMIN");
        when(incidentService.listAll("BOGUS", null)).thenThrow(new IllegalArgumentException("bad"));
        mockMvc.perform(get("/api/admin/incidents?status=BOGUS").header("Authorization", "Bearer " + token))
                .andExpect(status().isBadRequest());
    }
}
