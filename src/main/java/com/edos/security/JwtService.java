package com.edos.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.interfaces.DecodedJWT;
import com.edos.common.constants.Roles;
import com.edos.common.constants.SecurityConstants;
import com.edos.common.constants.ValidationConstants;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.util.Date;

@Service
public class JwtService {

    public record AuthUser(long userId, String email, String role) {}

    private final Algorithm algorithm;
    private final long expirationMs;

    public JwtService(
            @Value("${app.jwt.secret}") String secret,
            @Value("${app.jwt.expiration-ms}") long expirationMs
    ) {
        if (secret == null || secret.isBlank()
                || secret.getBytes(StandardCharsets.UTF_8).length < ValidationConstants.MIN_JWT_SECRET_BYTES) {
            throw new IllegalStateException("JWT_SECRET must be at least " + ValidationConstants.MIN_JWT_SECRET_BYTES + " bytes");
        }
        if (expirationMs <= 0) {
            throw new IllegalStateException("JWT expiration must be positive");
        }
        this.algorithm = Algorithm.HMAC256(secret);
        this.expirationMs = expirationMs;
    }

    public String generateToken(long userId, String email, String role) {
        Date now = new Date();
        return JWT.create()
                .withSubject(String.valueOf(userId))
                .withClaim(SecurityConstants.CLAIM_EMAIL, email)
                .withClaim(SecurityConstants.CLAIM_ROLE, role)
                .withIssuedAt(now)
                .withExpiresAt(new Date(now.getTime() + expirationMs))
                .sign(algorithm);
    }

    public AuthUser verify(String token) {
        DecodedJWT jwt = JWT.require(algorithm).build().verify(token);
        long userId;
        try {
            userId = Long.parseLong(jwt.getSubject());
        } catch (NumberFormatException | NullPointerException ex) {
            throw new JWTVerificationException("Invalid subject claim");
        }

        String email = jwt.getClaim(SecurityConstants.CLAIM_EMAIL).asString();
        String role = jwt.getClaim(SecurityConstants.CLAIM_ROLE).asString();
        if (email == null || email.isBlank() || role == null || !Roles.ALL_ROLES.contains(role)) {
            throw new JWTVerificationException("Invalid user claims");
        }
        return new AuthUser(userId, email, role);
    }
}
