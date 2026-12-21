package com.edos.security;

import com.auth0.jwt.JWT;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class JwtServiceTest {

    private static final String SECRET = "test-secret-key-at-least-32-characters-long";

    @Test
    void rejectsShortSecret() {
        assertThrows(IllegalStateException.class, () -> new JwtService("too-short", 60000));
    }

    @Test
    void rejectsNonNumericSubjectAndUnknownRole() {
        JwtService jwtService = new JwtService(SECRET, 60000);
        String badSub = JWT.create()
                .withSubject("abc")
                .withClaim("email", "u@edos.eg")
                .withClaim("role", "CITIZEN")
                .sign(Algorithm.HMAC256(SECRET));
        String badRole = JWT.create()
                .withSubject("1")
                .withClaim("email", "u@edos.eg")
                .withClaim("role", "SUPERUSER")
                .sign(Algorithm.HMAC256(SECRET));

        assertThrows(JWTVerificationException.class, () -> jwtService.verify(badSub));
        assertThrows(JWTVerificationException.class, () -> jwtService.verify(badRole));
    }
}
