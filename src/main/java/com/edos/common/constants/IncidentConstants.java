package com.edos.common.constants;

public final class IncidentConstants {

    public static final int DEFAULT_LIST_LIMIT = 100;
    public static final int ADMIN_DEFAULT_LIMIT = 500;
    public static final int ADMIN_MAX_LIMIT = 5000;
    public static final java.util.Set<String> INCIDENT_STATUSES = java.util.Set.of("PENDING", "ASSIGNED", "ARRIVED", "RESOLVED");
    public static final java.util.Set<String> DUTY_STATUSES = java.util.Set.of("OFF_DUTY", "AVAILABLE", "ON_MISSION");
    public static final int SRID_WGS84 = 4326;

    private IncidentConstants() {}
}
