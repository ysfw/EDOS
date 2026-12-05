package com.edos.operator.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.Instant;

@Schema(description = "Operator duty status and current GPS coordinates")
public record OperatorDutyResponse(
        @Schema(example = "12") long operatorId,
        @Schema(example = "AVAILABLE", allowableValues = {"OFF_DUTY", "AVAILABLE", "ON_MISSION"}) String dutyStatus,
        @Schema(nullable = true, example = "31.2001") Double latitude,
        @Schema(nullable = true, example = "29.9187") Double longitude,
        @Schema(nullable = true) Instant updatedAt
) {}
