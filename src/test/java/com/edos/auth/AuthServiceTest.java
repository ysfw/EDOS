package com.edos.auth;

import com.edos.auth.dto.LoginRequest;
import com.edos.auth.dto.SignupRequest;
import com.edos.security.JwtService;
import org.junit.jupiter.api.Test;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.transaction.support.TransactionTemplate;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class AuthServiceTest {

    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final JwtService jwtService = new JwtService("test-secret-key-at-least-32-characters-long", 3600000);
    private final TransactionTemplate tx = mock(TransactionTemplate.class);
    private final AuthService authService = new AuthService(jdbc, new BCryptPasswordEncoder(), jwtService, tx);

    @Test
    void signupRejectsAdminRole() {
        var req = new SignupRequest("Admin User", "a@edos.eg", "password123", "ADMIN");
        assertThrows(IllegalArgumentException.class, () -> authService.signup(req));
        verifyNoInteractions(jdbc);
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
