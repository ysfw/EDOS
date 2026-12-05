package com.edos.auth;

import com.edos.auth.dto.AuthResponse;
import com.edos.auth.dto.LoginRequest;
import com.edos.auth.dto.SignupRequest;
import com.edos.security.JwtService;
import org.junit.jupiter.api.Test;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

import java.sql.ResultSet;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class AuthServiceTest {

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final JwtService jwtService = new JwtService("test-secret-key-at-least-32-characters-long", 3600000);
    private final AuthService authService = new AuthService(jdbc, new BCryptPasswordEncoder(), jwtService);

    @Test
    void signupRejectsAdminRole() {
        var req = new SignupRequest("Admin User", "a@edos.eg", "password123", "ADMIN");
        assertThrows(IllegalArgumentException.class, () -> authService.signup(req));
        verifyNoInteractions(jdbc);
    }

    @Test
    @SuppressWarnings("unchecked")
    void signupCallsRegisterUserProcedureAndIssuesJwt() throws Exception {
        ResultSet rs = mock(ResultSet.class);
        when(rs.getLong("user_id")).thenReturn(42L);
        when(rs.getString("full_name")).thenReturn("Ali Amr");
        when(rs.getString("email")).thenReturn("ali@edos.eg");
        when(rs.getString("role")).thenReturn("OPERATOR");

        when(jdbc.queryForObject(
                eq("CALL sp_register_user(?, ?, ?, ?)"),
                any(RowMapper.class),
                eq("Ali Amr"),
                eq("ali@edos.eg"),
                anyString(),
                eq("OPERATOR")
        )).thenAnswer(inv -> {
            RowMapper<?> mapper = inv.getArgument(1);
            return mapper.mapRow(rs, 0);
        });

        AuthResponse res = authService.signup(new SignupRequest("  Ali Amr ", " ALI@edos.eg ", "password123", "operator"));

        assertEquals(42L, res.userId());
        assertEquals("Ali Amr", res.fullName());
        assertEquals("ali@edos.eg", res.email());
        assertEquals("OPERATOR", res.role());
        assertNotNull(res.token());
        assertEquals(42L, jwtService.verify(res.token()).userId());
    }

    @Test
    void loginRejectsUnknownEmail() {
        when(jdbc.queryForObject(anyString(), any(RowMapper.class), eq("missing@edos.eg")))
                .thenThrow(new EmptyResultDataAccessException(1));

        assertThrows(
                BadCredentialsException.class,
                () -> authService.login(new LoginRequest("missing@edos.eg", "password123"))
        );
    }
}
