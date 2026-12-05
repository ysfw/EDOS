package com.edos.auth;

import com.edos.auth.dto.AuthResponse;
import com.edos.auth.dto.LoginRequest;
import com.edos.auth.dto.SignupRequest;
import com.edos.common.constants.ErrorMessages;
import com.edos.common.constants.Roles;
import com.edos.security.JwtService;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.PreparedStatement;
import java.sql.Statement;
import java.util.Objects;

@Service
@RequiredArgsConstructor
public class AuthService {

    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;
    private final TransactionTemplate tx;

    public AuthResponse signup(SignupRequest req) {
        String role = req.role() == null ? "" : req.role().trim().toUpperCase();
        if (!Roles.SIGNUP_ROLES.contains(role)) {
            throw new IllegalArgumentException(ErrorMessages.INVALID_SIGNUP_ROLE);
        }

        String fullName = req.fullName().trim();
        String email = req.email().trim().toLowerCase();
        // Hash outside the DB transaction so Hikari connections aren't held during Bcrypt
        String hash = passwordEncoder.encode(req.password());

        long userId = Objects.requireNonNull(tx.execute(status -> {
            KeyHolder keys = new GeneratedKeyHolder();
            jdbc.update(con -> {
                PreparedStatement ps = con.prepareStatement(
                        "INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)",
                        Statement.RETURN_GENERATED_KEYS
                );
                ps.setString(1, fullName);
                ps.setString(2, email);
                ps.setString(3, hash);
                ps.setString(4, role);
                return ps;
            }, keys);

            Number key = keys.getKey();
            if (key == null) {
                throw new IllegalStateException("Failed to retrieve generated user_id");
            }
            long id = key.longValue();
            if (Roles.CITIZEN.equals(role)) {
                jdbc.update("INSERT INTO citizens (citizen_id, user_role) VALUES (?, 'CITIZEN')", id);
            } else {
                jdbc.update("INSERT INTO operators (operator_id, user_role) VALUES (?, 'OPERATOR')", id);
            }
            return id;
        }), "Transaction returned null");

        String token = jwtService.generateToken(userId, email, role);
        return new AuthResponse(token, userId, fullName, email, role);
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

    private record UserRow(long userId, String fullName, String email, String passwordHash, String role) {}
}
