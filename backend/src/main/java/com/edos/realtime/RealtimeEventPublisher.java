package com.edos.realtime;

import com.edos.realtime.contract.AssignmentPushedPayload;
import com.edos.realtime.contract.IncidentCreatedPayload;
import com.edos.realtime.contract.IncidentUpdatedPayload;
import com.edos.realtime.contract.OperatorStatusChangedPayload;

import java.time.Instant;

public interface RealtimeEventPublisher {
    void publishIncidentCreated(IncidentCreatedPayload event);

    void publishAssignmentDispatched(AssignmentPushedPayload assignment, long citizenId);

    void publishIncidentUpdated(IncidentUpdatedPayload event);

    void publishOperatorStatusChanged(OperatorStatusChangedPayload event);

    void publishOperatorLocation(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus);

    void publishOperatorOffDuty(long operatorId, Instant updatedAt);
}
