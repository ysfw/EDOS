package com.edos.auth;

import com.edos.auth.dto.AuthResponse;
import com.edos.auth.dto.LoginRequest;
import com.edos.auth.dto.SignupRequest;
import com.edos.auth.model.RegisteredUser;
import com.edos.auth.model.UserRow;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.Roles;
import com.edos.security.JwtService;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
@RequiredArgsConstructor
public class AuthService {

    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;

    public AuthResponse signup(SignupRequest req) {
        String role = req.role() == null ? "" : req.role().trim().toUpperCase();
        if (!Roles.SIGNUP_ROLES.contains(role)) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_SIGNUP_ROLE);
        }

        String fullName = req.fullName().trim();
        String email = req.email().trim().toLowerCase();
        // Hash outside the DB call so Hikari connections aren't held during Bcrypt.
        // Do not wrap sp_register_user in a Spring transaction; the procedure manages its own transaction.
        String hash = passwordEncoder.encode(req.password());

        RegisteredUser user = jdbc.queryForObject(
                "CALL sp_register_user(?, ?, ?, ?)",
                (rs, rowNum) -> new RegisteredUser(
                        rs.getLong("user_id"),
                        rs.getString("full_name"),
                        rs.getString("email"),
                        rs.getString("role")
                ),
                fullName, email, hash, role
        );
        if (user == null) {
            throw new IllegalStateException("sp_register_user returned no user record");
        }

        String token = jwtService.generateToken(user.userId(), user.email(), user.role());
        return new AuthResponse(token, user.userId(), user.fullName(), user.email(), user.role());
    }

    public AuthResponse login(LoginRequest req) {
        try {
            UserRow user = jdbc.queryForObject(
                    "SELECT user_id, full_name, email, password_hash, role FROM users WHERE email = ?",
                    (rs, rowNum) -> new UserRow(
                            rs.getLong("user_id"),
                            rs.getString("full_name"),
                            rs.getString("email"),
                            rs.getString("password_hash"),
                            rs.getString("role")
                    ),
                    req.email().trim().toLowerCase()
            );
            assert user != null;
            if (!passwordEncoder.matches(req.password(), user.passwordHash())) {
                throw new BadCredentialsException(ErrorMessages.INVALID_CREDENTIALS);
            }
            String token = jwtService.generateToken(user.userId(), user.email(), user.role());
            return new AuthResponse(token, user.userId(), user.fullName(), user.email(), user.role());
        } catch (EmptyResultDataAccessException ex) {
            throw new BadCredentialsException(ErrorMessages.INVALID_CREDENTIALS);
        }
    }
}
