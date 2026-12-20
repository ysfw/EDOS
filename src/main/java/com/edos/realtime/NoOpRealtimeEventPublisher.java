package com.edos.realtime;

import com.edos.realtime.contract.AssignmentPushedPayload;
import com.edos.realtime.contract.IncidentCreatedPayload;
import com.edos.realtime.contract.IncidentUpdatedPayload;
import com.edos.realtime.contract.OperatorStatusChangedPayload;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.time.Instant;

@Component
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "false")
public class NoOpRealtimeEventPublisher implements RealtimeEventPublisher {
    @Override
    public void publishIncidentCreated(IncidentCreatedPayload event) {}

    @Override
    public void publishAssignmentDispatched(AssignmentPushedPayload assignment, long citizenId) {}

    @Override
    public void publishIncidentUpdated(IncidentUpdatedPayload event) {}

    @Override
    public void publishOperatorStatusChanged(OperatorStatusChangedPayload event) {}

    @Override
    public void publishOperatorLocation(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus) {}

    @Override
    public void publishOperatorOffDuty(long operatorId, Instant updatedAt) {}
}
