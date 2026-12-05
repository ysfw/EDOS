package com.edos.operator.dto;

import com.edos.common.constants.ValidationConstants;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotNull;

@Schema(description = "Operator GPS coordinates")
public record LocationUpdateRequest(
        @Schema(description = "Latitude (WGS84)", example = "31.2001")
        @NotNull @DecimalMin(ValidationConstants.MIN_LAT) @DecimalMax(ValidationConstants.MAX_LAT) Double lat,

        @Schema(description = "Longitude (WGS84)", example = "29.9187")
        @NotNull @DecimalMin(ValidationConstants.MIN_LON) @DecimalMax(ValidationConstants.MAX_LON) Double lon
) {}
