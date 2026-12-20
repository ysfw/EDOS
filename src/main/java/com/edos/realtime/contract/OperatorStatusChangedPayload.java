package com.edos.realtime.contract;

import java.time.Instant;

public record OperatorStatusChangedPayload(
        long operatorId,
        String dutyStatus,
        Double lat,
        Double lon,
        Long activeIncidentId,
        Instant updatedAt
) {}
