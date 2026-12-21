package com.edos.auth.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "Authentication response containing JWT bearer token and user profile")
public record AuthResponse(
        @Schema(description = "JWT bearer token") String token,
        @Schema(example = "42") long userId,
        @Schema(example = "Youssef Walid") String fullName,
        @Schema(example = "youssef@edos.alex.eg") String email,
        @Schema(example = "CITIZEN") String role
) {}
