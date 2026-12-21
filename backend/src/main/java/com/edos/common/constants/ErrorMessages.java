package com.edos.common.constants;

public final class ErrorMessages {

    public static final String VALIDATION_FAILED = "Validation failed";
    public static final String RESOURCE_EXISTS = "Resource already exists";
    public static final String INVALID_CREDENTIALS = "Invalid email or password";
    public static final String INVALID_SIGNUP_ROLE = "role must be CITIZEN or OPERATOR";
    public static final String INCIDENT_NOT_FOUND = "Incident not found: ";
    public static final String INCIDENT_FORBIDDEN = "Access denied for this incident";
    public static final String INVALID_COORDINATES = "Coordinates must be finite numbers";
    public static final String MALFORMED_REQUEST = "Malformed request body or parameter";
    public static final String INTERNAL_ERROR = "Internal server error";
    public static final String INVALID_INCIDENT_STATUS = "status must be one of PENDING, ASSIGNED, ARRIVED, RESOLVED";
    public static final String INVALID_DUTY_STATUS = "status must be one of OFF_DUTY, AVAILABLE, ON_MISSION";

    private ErrorMessages() {}
}
