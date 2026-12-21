package com.edos.realtime;

import com.edos.common.constants.Roles;
import com.edos.realtime.contract.AssignmentPushedPayload;
import com.edos.realtime.contract.IncidentCreatedPayload;
import com.edos.realtime.contract.IncidentUpdatedPayload;
import com.edos.realtime.contract.OperatorStatusChangedPayload;
import com.edos.realtime.contract.WsEnvelope;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

import static com.edos.realtime.contract.WsEventTypes.*;

@Slf4j
@Component
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class WsRealtimeEventPublisher implements RealtimeEventPublisher {
    private final WsSessionRegistry registry;
    private final AdminLocationBatcher locationBatcher;
    private final ObjectMapper mapper;
    private final Executor adminOutboundExecutor;
    private final MeterRegistry meters;
    private final Map<Long, OperatorStatusStamp> lastOperatorStatus = new HashMap<>();

    public WsRealtimeEventPublisher(WsSessionRegistry registry, AdminLocationBatcher locationBatcher,
                                    ObjectMapper mapper, @Qualifier("adminOutboundExecutor") Executor adminOutboundExecutor,
                                    MeterRegistry meters) {
        this.registry = registry;
        this.locationBatcher = locationBatcher;
        this.mapper = mapper;
        this.adminOutboundExecutor = adminOutboundExecutor;
        this.meters = meters;
    }

    @Override
    public void publishIncidentCreated(IncidentCreatedPayload event) {
        onAdminLane(() -> pushAdmins(INCIDENT_CREATED, event));
    }

    @Override
    public void publishAssignmentDispatched(AssignmentPushedPayload assignment, long citizenId) {
        var update = new IncidentUpdatedPayload(assignment.incidentId(), citizenId, "ASSIGNED",
                assignment.operatorId(), assignment.assignedAt(), null, null,
                assignment.lat(), assignment.lon(), assignment.severity());

        onAdminLane(() -> {
            pushAdmins(INCIDENT_UPDATED, update);
            pushOperatorStatus(new OperatorStatusChangedPayload(assignment.operatorId(),
                    "ON_MISSION", null, null, assignment.incidentId(), assignment.assignedAt()));
        });
        pushTarget(registry.getCitizen(citizenId), Roles.CITIZEN, INCIDENT_UPDATED, update);
        pushTarget(registry.getOperator(assignment.operatorId()), Roles.OPERATOR, ASSIGNMENT_PUSHED, assignment);
    }

    @Override
    public void publishIncidentUpdated(IncidentUpdatedPayload event) {
        ManagedSession citizen = registry.getCitizen(event.citizenId());
        if (citizen == null) {
            mark(INCIDENT_UPDATED, Roles.CITIZEN, "recipient_offline");
        }
        onAdminLane(() -> {
            if (citizen != null) {
                pushTarget(citizen, Roles.CITIZEN, INCIDENT_UPDATED, event);
            }
            pushAdmins(INCIDENT_UPDATED, event);
        });
    }

    @Override
    public void publishOperatorStatusChanged(OperatorStatusChangedPayload event) {
        onAdminLane(() -> pushOperatorStatus(event));
    }

    @Override
    public void publishOperatorLocation(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus) {
        locationBatcher.record(operatorId, lat, lon, updatedAt, dutyStatus);
    }

    @Override
    public void publishOperatorOffDuty(long operatorId, Instant updatedAt) {
        onAdminLane(() -> pushOperatorStatus(new OperatorStatusChangedPayload(
                operatorId, "OFF_DUTY", null, null, null, updatedAt)));
    }

    private void pushOperatorStatus(OperatorStatusChangedPayload event) {
        OperatorStatusStamp previous = lastOperatorStatus.get(event.operatorId());
        if (previous != null && (event.updatedAt().isBefore(previous.updatedAt())
                || (event.updatedAt().equals(previous.updatedAt())
                && ("ON_MISSION".equals(previous.dutyStatus()) || "OFF_DUTY".equals(previous.dutyStatus()))
                && "AVAILABLE".equals(event.dutyStatus())))) {
            return;
        }
        lastOperatorStatus.put(event.operatorId(), new OperatorStatusStamp(event.updatedAt(), event.dutyStatus()));
        if ("OFF_DUTY".equals(event.dutyStatus())) {
            locationBatcher.markOffDutyOnAdminLane(event.operatorId(), event.updatedAt());
        }
        pushAdmins(OPERATOR_STATUS_CHANGED, event);
    }

    private void pushTarget(ManagedSession session, String role, String type, Object event) {
        if (session == null) {
            mark(type, role, "recipient_offline");
            return;
        }
        try {
            TextMessage frame = encode(type, event);
            boolean enqueued = event instanceof AssignmentPushedPayload assignment
                    ? session.enqueueLiveAssignment(assignment.assignmentId(), frame) : session.enqueue(frame);
            mark(type, role, enqueued ? "delivered" : "send_failed");
        } catch (JsonProcessingException | RuntimeException ex) {
            mark(type, role, "send_failed");
            log.warn("Could not publish WebSocket event {} to {}", type, role, ex);
        }
    }

    private void pushAdmins(String type, Object event) {
        if (!registry.hasAdmins()) {
            mark(type, Roles.ADMIN, "recipient_offline");
            return;
        }
        try {
            TextMessage frame = encode(type, event);
            for (ManagedSession session : registry.adminSessions()) {
                mark(type, Roles.ADMIN, session.enqueue(frame) ? "delivered" : "send_failed");
            }
        } catch (JsonProcessingException | RuntimeException ex) {
            mark(type, Roles.ADMIN, "send_failed");
            log.warn("Could not publish WebSocket event {} to Admins", type, ex);
        }
    }

    private TextMessage encode(String type, Object event) throws JsonProcessingException {
        return new TextMessage(mapper.writeValueAsString(new WsEnvelope<>(1, type, Instant.now(), event)));
    }

    private void onAdminLane(Runnable task) {
        try {
            adminOutboundExecutor.execute(task);
        } catch (RejectedExecutionException ex) {
            log.debug("Admin outbound event submission rejected", ex);
        }
    }

    private void mark(String type, String role, String outcome) {
        meters.counter("ws.push.total", "type", type, "role", role, "outcome", outcome).increment();
    }

    private record OperatorStatusStamp(Instant updatedAt, String dutyStatus) {}
}
