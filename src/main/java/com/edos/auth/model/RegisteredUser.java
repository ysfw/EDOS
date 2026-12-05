package com.edos.auth.model;

public record RegisteredUser(
        long userId,
        String fullName,
        String email,
        String role
) {}
