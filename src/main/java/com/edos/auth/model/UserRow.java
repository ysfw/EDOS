package com.edos.auth.model;

public record UserRow(
        long userId,
        String fullName,
        String email,
        String passwordHash,
        String role
) {}
