package com.edos.admin;

import java.util.List;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.edos.admin.dto.AdminStatsResponse;
import com.edos.admin.dto.OperatorResponse;
import com.edos.citizen.IncidentService;
import com.edos.citizen.dto.IncidentResponse;
import com.edos.common.constants.ApiRoutes;
import com.edos.common.constants.SecurityConstants;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping(ApiRoutes.ADMIN_BASE)
@RequiredArgsConstructor
@SecurityRequirement(name = SecurityConstants.BEARER_AUTH_SCHEME)
@Tag(name = "Admin", description = "Read-only operational overview (ADMIN only)")
public class AdminController {

    private final IncidentService incidentService;
    private final AdminService adminService;

    @GetMapping("/incidents")
    @Operation(summary = "List all incidents, newest first (ADMIN only)")
    @ApiResponse(responseCode = "200", description = "Incidents with assignment timeline")
    @ApiResponse(responseCode = "400", description = "Invalid status filter")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    @ApiResponse(responseCode = "403", description = "Caller is not an ADMIN")
    public List<IncidentResponse> incidents(
            @Parameter(description = "Filter: PENDING, ASSIGNED, ARRIVED or RESOLVED")
            @RequestParam(required = false) String status,
            @Parameter(description = "Max rows (default 500, max 5000)")
            @RequestParam(required = false) Integer limit
    ) {
        return incidentService.listAll(status, limit);
    }

    @GetMapping("/operators")
    @Operation(summary = "List all operators with duty status, location and active mission (ADMIN only)")
    @ApiResponse(responseCode = "200", description = "Operators")
    @ApiResponse(responseCode = "400", description = "Invalid status filter")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    @ApiResponse(responseCode = "403", description = "Caller is not an ADMIN")
    public List<OperatorResponse> operators(
            @Parameter(description = "Filter: OFF_DUTY, AVAILABLE or ON_MISSION")
            @RequestParam(required = false) String status
    ) {
        return adminService.listOperators(status);
    }

    @GetMapping("/stats")
    @Operation(summary = "Get response-time, incident rate, and unit utilization statistics (ADMIN only)")
    @ApiResponse(responseCode = "200", description = "Aggregated statistics from MySQL views")
    @ApiResponse(responseCode = "400", description = "Invalid windowMinutes")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    @ApiResponse(responseCode = "403", description = "Caller is not an ADMIN")
    public AdminStatsResponse stats(
            @Parameter(description = "Lookback window in minutes (0 = all time, default 60)")
            @RequestParam(defaultValue = "60") int windowMinutes
    ) {
        return adminService.getStats(windowMinutes);
    }
}
