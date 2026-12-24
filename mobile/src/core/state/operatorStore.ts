import { ActiveAssignment, Incident, OperatorDuty, OperatorDutyStatus } from '../api/types';
import { AssignmentPushedData } from '../realtime/wsTypes';

const MAX_RESOLVED_HISTORY = 50;

export type OperatorMissionStatus = 'ASSIGNED' | 'ARRIVED';

export interface OperatorMission {
  assignmentId: number;
  incidentId: number;
  operatorId: number;
  status: OperatorMissionStatus;
  assignedAt: string;
  arrivedAt: string | null;
  severity: number | null;
  description: string | null;
  lat: number | null;
  lon: number | null;
  dispatchDistanceM: number | null;
}

export interface OperatorState {
  dutyStatus: OperatorDutyStatus;
  lastKnownLat: number | null;
  lastKnownLon: number | null;
  locationUpdatedAt: string | null;
  activeMission: OperatorMission | null;
  hasSyncedDuty: boolean;
  resolvedAssignmentIds: number[];
}

export type OperatorAction =
  | { type: 'duty_loaded'; duty: OperatorDuty; missionIdAtRequestStart?: number | null }
  | { type: 'duty_on_succeeded'; duty: OperatorDuty }
  | { type: 'duty_off_succeeded'; duty: OperatorDuty }
  | { type: 'duty_off_conflict' }
  | { type: 'location_updated'; duty: OperatorDuty }
  | { type: 'assignment_pushed'; payload: AssignmentPushedData }
  | { type: 'assignment_fallback_loaded'; assignment: ActiveAssignment; incident?: Incident | null }
  | { type: 'assignment_arrived'; payload: ActiveAssignment }
  | { type: 'assignment_resolved'; payload: ActiveAssignment }
  | { type: 'reset'; initialDutyStatus?: OperatorDutyStatus };

export function createInitialOperatorState(
  initialDutyStatus: OperatorDutyStatus = 'OFF_DUTY',
): OperatorState {
  return {
    dutyStatus: initialDutyStatus,
    lastKnownLat: null,
    lastKnownLon: null,
    locationUpdatedAt: null,
    activeMission: null,
    hasSyncedDuty: false,
    resolvedAssignmentIds: [],
  };
}

function appendResolvedId(resolvedIds: number[], assignmentId: number): number[] {
  if (resolvedIds.includes(assignmentId)) {
    return resolvedIds;
  }
  const next = [...resolvedIds, assignmentId];
  return next.length > MAX_RESOLVED_HISTORY ? next.slice(next.length - MAX_RESOLVED_HISTORY) : next;
}

function mergeMissionStatus(
  current: OperatorMissionStatus,
  incoming: OperatorMissionStatus,
): OperatorMissionStatus {
  return current === 'ARRIVED' || incoming === 'ARRIVED' ? 'ARRIVED' : 'ASSIGNED';
}

export function operatorReducer(state: OperatorState, action: OperatorAction): OperatorState {
  switch (action.type) {
    case 'duty_loaded': {
      const { duty, missionIdAtRequestStart } = action;
      const shouldClearResolvedMission =
        duty.dutyStatus !== 'ON_MISSION' &&
        state.activeMission !== null &&
        missionIdAtRequestStart !== undefined &&
        missionIdAtRequestStart !== null &&
        state.activeMission.assignmentId === missionIdAtRequestStart;

      if (shouldClearResolvedMission) {
        // Server confirmed the pre-request mission is no longer active; clear it and block stale WS replays.
        return {
          ...state,
          hasSyncedDuty: true,
          dutyStatus: duty.dutyStatus,
          activeMission: null,
          resolvedAssignmentIds: appendResolvedId(state.resolvedAssignmentIds, missionIdAtRequestStart),
          lastKnownLat: duty.lat ?? state.lastKnownLat,
          lastKnownLon: duty.lon ?? state.lastKnownLon,
          locationUpdatedAt: duty.updatedAt ?? state.locationUpdatedAt,
        };
      }

      const nextDutyStatus: OperatorDutyStatus =
        state.activeMission !== null ? 'ON_MISSION' : duty.dutyStatus;
      return {
        ...state,
        hasSyncedDuty: true,
        dutyStatus: nextDutyStatus,
        lastKnownLat: duty.lat ?? state.lastKnownLat,
        lastKnownLon: duty.lon ?? state.lastKnownLon,
        locationUpdatedAt: duty.updatedAt ?? state.locationUpdatedAt,
      };
    }

    case 'duty_on_succeeded': {
      const { duty } = action;
      const nextDutyStatus: OperatorDutyStatus =
        state.activeMission === null && state.dutyStatus !== 'ON_MISSION'
          ? 'AVAILABLE'
          : state.dutyStatus;
      return {
        ...state,
        dutyStatus: nextDutyStatus,
        lastKnownLat: duty.lat ?? state.lastKnownLat,
        lastKnownLon: duty.lon ?? state.lastKnownLon,
        locationUpdatedAt: duty.updatedAt ?? state.locationUpdatedAt,
      };
    }

    case 'duty_off_succeeded': {
      if (state.activeMission !== null) {
        return state;
      }
      return {
        ...state,
        dutyStatus: 'OFF_DUTY',
      };
    }

    case 'duty_off_conflict': {
      return {
        ...state,
        dutyStatus: 'ON_MISSION',
      };
    }

    case 'location_updated': {
      const { duty } = action;
      return {
        ...state,
        lastKnownLat: duty.lat ?? state.lastKnownLat,
        lastKnownLon: duty.lon ?? state.lastKnownLon,
        locationUpdatedAt: duty.updatedAt ?? state.locationUpdatedAt,
      };
    }

    case 'assignment_pushed': {
      const { payload } = action;
      if (state.resolvedAssignmentIds.includes(payload.assignmentId)) {
        return state;
      }
      if (state.activeMission !== null && payload.assignmentId < state.activeMission.assignmentId) {
        return state;
      }

      if (state.activeMission !== null && payload.assignmentId === state.activeMission.assignmentId) {
        return {
          ...state,
          dutyStatus: 'ON_MISSION',
          activeMission: {
            assignmentId: state.activeMission.assignmentId,
            incidentId: payload.incidentId,
            operatorId: payload.operatorId,
            status: mergeMissionStatus(state.activeMission.status, payload.status),
            assignedAt: state.activeMission.assignedAt,
            arrivedAt: state.activeMission.arrivedAt ?? payload.arrivedAt,
            severity: payload.severity,
            description: payload.description,
            lat: payload.lat,
            lon: payload.lon,
            // Reconnect recovery sends dispatchDistanceM: null; preserve the live push distance when known.
            dispatchDistanceM: payload.dispatchDistanceM ?? state.activeMission.dispatchDistanceM,
          },
        };
      }

      return {
        ...state,
        dutyStatus: 'ON_MISSION',
        activeMission: {
          assignmentId: payload.assignmentId,
          incidentId: payload.incidentId,
          operatorId: payload.operatorId,
          status: payload.status,
          assignedAt: payload.assignedAt,
          arrivedAt: payload.arrivedAt,
          severity: payload.severity,
          description: payload.description,
          lat: payload.lat,
          lon: payload.lon,
          dispatchDistanceM: payload.dispatchDistanceM,
        },
      };
    }

    case 'assignment_fallback_loaded': {
      const { assignment, incident } = action;
      if (assignment.status === 'RESOLVED' || assignment.resolvedAt !== null) {
        return {
          ...state,
          resolvedAssignmentIds: appendResolvedId(state.resolvedAssignmentIds, assignment.assignmentId),
        };
      }
      if (assignment.status !== 'ASSIGNED' && assignment.status !== 'ARRIVED') {
        return state;
      }
      if (state.resolvedAssignmentIds.includes(assignment.assignmentId)) {
        return state;
      }
      if (
        state.activeMission !== null &&
        assignment.assignmentId < state.activeMission.assignmentId
      ) {
        return state;
      }

      if (
        state.activeMission !== null &&
        state.activeMission.assignmentId === assignment.assignmentId
      ) {
        return {
          ...state,
          dutyStatus: 'ON_MISSION',
          activeMission: {
            ...state.activeMission,
            status: mergeMissionStatus(state.activeMission.status, assignment.status),
            arrivedAt: state.activeMission.arrivedAt ?? assignment.arrivedAt,
            severity: state.activeMission.severity ?? incident?.severity ?? null,
            description: state.activeMission.description ?? incident?.description ?? null,
            lat: state.activeMission.lat ?? incident?.lat ?? null,
            lon: state.activeMission.lon ?? incident?.lon ?? null,
          },
        };
      }

      return {
        ...state,
        dutyStatus: 'ON_MISSION',
        activeMission: {
          assignmentId: assignment.assignmentId,
          incidentId: assignment.incidentId,
          operatorId: assignment.operatorId,
          status: assignment.status,
          assignedAt: assignment.assignedAt,
          arrivedAt: assignment.arrivedAt,
          severity: incident?.severity ?? null,
          description: incident?.description ?? null,
          lat: incident?.lat ?? null,
          lon: incident?.lon ?? null,
          dispatchDistanceM: null,
        },
      };
    }

    case 'assignment_arrived': {
      const { payload } = action;
      if (
        state.activeMission === null ||
        state.activeMission.assignmentId !== payload.assignmentId
      ) {
        return state;
      }
      return {
        ...state,
        dutyStatus: 'ON_MISSION',
        activeMission: {
          ...state.activeMission,
          status: 'ARRIVED',
          arrivedAt: payload.arrivedAt ?? state.activeMission.arrivedAt,
        },
      };
    }

    case 'assignment_resolved': {
      const { payload } = action;
      const nextResolvedIds = appendResolvedId(state.resolvedAssignmentIds, payload.assignmentId);
      // If chained dispatch already pushed a newer mission before /resolve returned, keep it active.
      if (
        state.activeMission !== null &&
        state.activeMission.assignmentId === payload.assignmentId
      ) {
        return {
          ...state,
          dutyStatus: 'AVAILABLE',
          activeMission: null,
          resolvedAssignmentIds: nextResolvedIds,
        };
      }
      return {
        ...state,
        resolvedAssignmentIds: nextResolvedIds,
      };
    }

    case 'reset': {
      return createInitialOperatorState(action.initialDutyStatus);
    }
  }
}
