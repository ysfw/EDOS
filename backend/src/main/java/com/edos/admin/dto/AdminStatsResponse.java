package com.edos.admin.dto;

import io.swagger.v3.oas.annotations.media.Schema;

@Schema(description = "Operational dispatch statistics computed from MySQL views")
public record AdminStatsResponse(
        @Schema(description = "Aggregation window in minutes (0 = all time)", example = "60") int windowMinutes,
        @Schema(example = "1000") long totalIncidents,
        @Schema(example = "1000.0") double incidentsPerHour,
        @Schema(nullable = true, example = "24.5") Double avgResponseTimeSec,
        @Schema(nullable = true, example = "6.1") Double minResponseTimeSec,
        @Schema(nullable = true, example = "82.4") Double maxResponseTimeSec,
        @Schema(nullable = true, example = "1.8") Double avgDispatchLatencySec,
        @Schema(example = "300") int totalOperators,
        @Schema(example = "140") int availableOperators,
        @Schema(example = "100") int onMissionOperators,
        @Schema(example = "60") int offDutyOperators,
        @Schema(example = "41.67") double utilizationPct
) {}
