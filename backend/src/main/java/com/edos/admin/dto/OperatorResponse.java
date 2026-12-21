package com.edos.admin.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.Instant;

@Schema(description = "Operator with duty status, last known location and active mission")
public record OperatorResponse(
        @Schema(example = "12") long operatorId,
        @Schema(example = "Unit Alpha") String fullName,
        @Schema(example = "AVAILABLE", allowableValues = {"OFF_DUTY", "AVAILABLE", "ON_MISSION"}) String dutyStatus,
        @Schema(nullable = true, example = "31.2001") Double lat,
        @Schema(nullable = true, example = "29.9187") Double lon,
        @Schema(nullable = true) Instant locationUpdatedAt,
        @Schema(nullable = true, example = "101") Long activeIncidentId
) {}
