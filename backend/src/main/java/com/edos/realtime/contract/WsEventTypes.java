package com.edos.realtime.contract;

public final class WsEventTypes {
    public static final String CONNECTED = "connected";
    public static final String ASSIGNMENT_PUSHED = "assignment_pushed";
    public static final String INCIDENT_CREATED = "incident_created";
    public static final String INCIDENT_UPDATED = "incident_updated";
    public static final String OPERATOR_STATUS_CHANGED = "operator_status_changed";
    public static final String OPERATOR_LOCATIONS_BATCH = "operator_locations_batch";

    private WsEventTypes() {}
}
