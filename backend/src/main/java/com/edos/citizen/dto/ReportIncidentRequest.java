package com.edos.citizen.dto;

import com.edos.common.constants.ValidationConstants;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.*;

@Schema(description = "Emergency incident report payload")
public record ReportIncidentRequest(
        @Schema(description = "Latitude (WGS84)", example = "31.2001")
        @NotNull @DecimalMin(ValidationConstants.MIN_LAT) @DecimalMax(ValidationConstants.MAX_LAT) Double lat,

        @Schema(description = "Longitude (WGS84)", example = "29.9187")
        @NotNull @DecimalMin(ValidationConstants.MIN_LON) @DecimalMax(ValidationConstants.MAX_LON) Double lon,

        @Schema(description = "Incident severity (1 = lowest, 5 = highest)", minimum = "1", maximum = "5", example = "4")
        @NotNull @Min(ValidationConstants.MIN_SEVERITY) @Max(ValidationConstants.MAX_SEVERITY) Integer severity,

        @Schema(description = "Short description of the emergency", example = "Multi-vehicle collision on Corniche")
        @NotBlank @Size(max = ValidationConstants.MAX_DESCRIPTION_LENGTH) String description
) {}
