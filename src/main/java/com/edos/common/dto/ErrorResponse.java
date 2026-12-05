package com.edos.common.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.Instant;

@Schema(description = "Standard API error response")
public record ErrorResponse(
        @Schema(example = "400") int status,
        @Schema(example = "Validation failed") String error,
        @Schema(example = "2026-12-05T14:00:00Z") Instant timestamp
) {
    public ErrorResponse(int status, String error) {
        this(status, error, Instant.now());
    }
}
