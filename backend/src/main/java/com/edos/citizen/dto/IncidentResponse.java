package com.edos.citizen.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.Instant;

@Schema(description = "Incident details and assignment timeline")
public record IncidentResponse(
        @Schema(example = "101") long incidentId,
        @Schema(example = "42") long citizenId,
        @Schema(example = "31.2001") double lat,
        @Schema(example = "29.9187") double lon,
        @Schema(example = "4") int severity,
        @Schema(example = "Multi-vehicle collision on Corniche") String description,
        @Schema(example = "PENDING", allowableValues = {"PENDING", "ASSIGNED", "ARRIVED", "RESOLVED"}) String status,
        Instant createdAt,
        @Schema(nullable = true, example = "12") Long operatorId,
        @Schema(nullable = true) Instant assignedAt,
        @Schema(nullable = true) Instant arrivedAt,
        @Schema(nullable = true) Instant resolvedAt
) {}
