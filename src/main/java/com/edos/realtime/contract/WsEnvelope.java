package com.edos.realtime.contract;

import java.time.Instant;

public record WsEnvelope<T>(
        int v,
        String type,
        Instant timestamp,
        T data
) {}
