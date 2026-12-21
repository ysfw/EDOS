package com.edos.operator;

import com.edos.common.constants.ApiRoutes;
import com.edos.common.constants.SecurityConstants;
import com.edos.operator.dto.AssignmentResponse;
import com.edos.operator.dto.LocationUpdateRequest;
import com.edos.operator.dto.OperatorDutyResponse;
import com.edos.security.AuthUser;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping(ApiRoutes.OPERATORS_BASE)
@RequiredArgsConstructor
@SecurityRequirement(name = SecurityConstants.BEARER_AUTH_SCHEME)
@Tag(name = "Operators", description = "Operator duty status, GPS location, and assignment lifecycle (OPERATOR only)")
public class OperatorController {

    private final OperatorService operatorService;

    @GetMapping("/duty")
    @Operation(summary = "Get current operator duty status and last known GPS coordinates")
    @ApiResponse(responseCode = "200", description = "Operator duty status")
    @ApiResponse(responseCode = "401", description = "Missing or invalid JWT")
    @ApiResponse(responseCode = "403", description = "Caller is not an OPERATOR")
    @ApiResponse(responseCode = "404", description = "Operator not found")
    public OperatorDutyResponse getDutyStatus(@AuthenticationPrincipal AuthUser user) {
        return operatorService.getDutyStatus(user.userId());
    }

    @PostMapping("/duty/on")
    @Operation(summary = "Go on duty with initial GPS coordinates and dispatch pending incident if available")
    @ApiResponse(responseCode = "200", description = "Operator is on duty")
    @ApiResponse(responseCode = "400", description = "Invalid coordinates")
    @ApiResponse(responseCode = "409", description = "Operator already ON_MISSION")
    public OperatorDutyResponse goOnDuty(
            @AuthenticationPrincipal AuthUser user,
            @Valid @RequestBody LocationUpdateRequest request
    ) {
        return operatorService.goOnDuty(user.userId(), request);
    }

    @PostMapping("/duty/off")
    @Operation(summary = "Go off duty")
    @ApiResponse(responseCode = "200", description = "Operator is off duty")
    @ApiResponse(responseCode = "409", description = "Operator currently ON_MISSION")
    public OperatorDutyResponse goOffDuty(@AuthenticationPrincipal AuthUser user) {
        return operatorService.goOffDuty(user.userId());
    }

    @PutMapping("/location")
    @Operation(summary = "Update operator GPS coordinates")
    @ApiResponse(responseCode = "200", description = "Location updated")
    @ApiResponse(responseCode = "400", description = "Invalid coordinates")
    public OperatorDutyResponse updateLocation(
            @AuthenticationPrincipal AuthUser user,
            @Valid @RequestBody LocationUpdateRequest request
    ) {
        return operatorService.updateLocation(user.userId(), request);
    }

    @GetMapping("/assignments/active")
    @Operation(summary = "Get the operator's current active assignment")
    @ApiResponse(responseCode = "200", description = "Active assignment")
    @ApiResponse(responseCode = "404", description = "No active assignment")
    public AssignmentResponse activeAssignment(@AuthenticationPrincipal AuthUser user) {
        return operatorService.getActiveAssignment(user.userId());
    }

    @PostMapping("/assignments/{assignmentId}/arrive")
    @Operation(summary = "Mark an assigned incident as ARRIVED")
    @ApiResponse(responseCode = "200", description = "Assignment marked arrived")
    @ApiResponse(responseCode = "403", description = "Assignment belongs to another operator")
    @ApiResponse(responseCode = "404", description = "Assignment not found")
    @ApiResponse(responseCode = "409", description = "Already arrived or resolved")
    public AssignmentResponse arrive(
            @PathVariable long assignmentId,
            @AuthenticationPrincipal AuthUser user
    ) {
        return operatorService.markArrived(assignmentId, user.userId());
    }

    @PostMapping("/assignments/{assignmentId}/resolve")
    @Operation(summary = "Mark an arrived assignment as RESOLVED and dispatch next pending incident")
    @ApiResponse(responseCode = "200", description = "Assignment resolved")
    @ApiResponse(responseCode = "403", description = "Assignment belongs to another operator")
    @ApiResponse(responseCode = "404", description = "Assignment not found")
    @ApiResponse(responseCode = "409", description = "Not yet arrived or already resolved")
    public AssignmentResponse resolve(
            @PathVariable long assignmentId,
            @AuthenticationPrincipal AuthUser user
    ) {
        return operatorService.markResolved(assignmentId, user.userId());
    }
}
