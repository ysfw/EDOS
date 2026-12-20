package com.edos.security;

public record AuthUser(
        long userId,
        String email,
        String role
) {}
