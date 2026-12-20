package com.edos.operator.dto;

import io.swagger.v3.oas.annotations.media.Schema;

import java.time.Instant;

@Schema(description = "Operator assignment lifecycle details")
public record AssignmentResponse(
        @Schema(example = "55") long assignmentId,
        @Schema(example = "101") long incidentId,
        @Schema(example = "12") long operatorId,
        @Schema(example = "ARRIVED", allowableValues = {"ASSIGNED", "ARRIVED", "RESOLVED"}) String incidentStatus,
        @Schema(nullable = true, example = "ON_MISSION") String operatorStatus,
        Instant assignedAt,
        @Schema(nullable = true) Instant arrivedAt,
        @Schema(nullable = true) Instant resolvedAt
) {}
