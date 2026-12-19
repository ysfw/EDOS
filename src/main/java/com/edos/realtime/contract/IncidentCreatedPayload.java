package com.edos.realtime.contract;

import java.time.Instant;

public record IncidentCreatedPayload(
        long incidentId,
        long citizenId,
        double lat,
        double lon,
        int severity,
        String description,
        String status,
        Instant createdAt
) {}
