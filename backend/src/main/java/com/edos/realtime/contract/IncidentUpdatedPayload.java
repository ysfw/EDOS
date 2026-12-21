package com.edos.realtime.contract;

import java.time.Instant;

public record IncidentUpdatedPayload(
        long incidentId,
        long citizenId,
        String status,
        Long operatorId,
        Instant assignedAt,
        Instant arrivedAt,
        Instant resolvedAt,
        double lat,
        double lon,
        int severity
) {}
