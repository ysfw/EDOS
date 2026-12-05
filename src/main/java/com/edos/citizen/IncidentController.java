package com.edos.citizen;

import com.edos.citizen.dto.IncidentResponse;
import com.edos.citizen.dto.ReportIncidentRequest;
import com.edos.common.constants.ApiRoutes;
import com.edos.common.constants.SecurityConstants;
import com.edos.security.JwtService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping(ApiRoutes.INCIDENTS_BASE)
@RequiredArgsConstructor
@SecurityRequirement(name = SecurityConstants.BEARER_AUTH_SCHEME)
@Tag(name = "Incidents", description = "Citizen emergency reporting and status lookup")
public class IncidentController {

    private final IncidentService incidentService;

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Operation(summary = "Report a new emergency incident (CITIZEN only)")
    @ApiResponse(responseCode = "201", description = "Incident created")
    @ApiResponse(responseCode = "400", description = "Invalid coordinates, severity, or description")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    @ApiResponse(responseCode = "403", description = "Caller is not a CITIZEN")
    public IncidentResponse report(
            @AuthenticationPrincipal JwtService.AuthUser user,
            @Valid @RequestBody ReportIncidentRequest request
    ) {
        return incidentService.report(user.userId(), request);
    }

    @GetMapping("/mine")
    @Operation(summary = "List incidents reported by the authenticated citizen (CITIZEN only)")
    @ApiResponse(responseCode = "200", description = "List of citizen incidents")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    public List<IncidentResponse> mine(@AuthenticationPrincipal JwtService.AuthUser user) {
        return incidentService.listForCitizen(user.userId());
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get incident details by ID (owner citizen, assigned operator, or admin)")
    @ApiResponse(responseCode = "200", description = "Incident found")
    @ApiResponse(responseCode = "403", description = "Not authorized to view this incident")
    @ApiResponse(responseCode = "404", description = "Incident not found")
    public IncidentResponse getById(
            @PathVariable long id,
            @AuthenticationPrincipal JwtService.AuthUser user
    ) {
        return incidentService.getById(id, user.userId(), user.role());
    }
}
