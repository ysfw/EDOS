package com.edos.common.constants;

public final class ApiRoutes {

    public static final String AUTH_BASE = "/api/auth";
    public static final String INCIDENTS_BASE = "/api/incidents";
    public static final String INCIDENTS_MINE = "/api/incidents/mine";
    public static final String ADMIN_BASE = "/api/admin";
    public static final String ADMIN_ALL = "/api/admin/**";
    public static final String OPERATORS_BASE = "/api/operators";
    public static final String OPERATORS_ALL = "/api/operators/**";

    public static final String WS_ENDPOINT = "/ws";
    public static final String ACTUATOR_HEALTH = "/actuator/health";
    public static final String ACTUATOR_ALL = "/actuator/**";

    private ApiRoutes() {}
}
