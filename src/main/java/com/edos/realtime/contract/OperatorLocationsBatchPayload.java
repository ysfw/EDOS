package com.edos.realtime.contract;

import java.util.List;

public record OperatorLocationsBatchPayload(
        List<OperatorLocationItem> updates
) {}
