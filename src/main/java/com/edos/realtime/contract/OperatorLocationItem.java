package com.edos.realtime.contract;

import java.time.Instant;

public record OperatorLocationItem(
        long operatorId,
        double lat,
        double lon,
        Instant updatedAt
) {}
