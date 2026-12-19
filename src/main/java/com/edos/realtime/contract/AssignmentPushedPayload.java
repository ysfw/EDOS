package com.edos.realtime.contract;

import java.time.Instant;

public record AssignmentPushedPayload(
        long assignmentId,
        long incidentId,
        long operatorId,
        String status,
        int severity,
        String description,
        double lat,
        double lon,
        Instant assignedAt,
        Instant arrivedAt,
        Double dispatchDistanceM
) {}
