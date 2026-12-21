import { Incident, IncidentStatus } from '../api/types';
import { IncidentUpdatedData } from '../realtime/wsTypes';

export type CitizenIncident = Omit<Incident, 'description' | 'createdAt'> & {
  description: string | null;
  createdAt: string | null;
};

export interface CitizenState {
  byId: Record<number, CitizenIncident>;
  orderedIds: number[];
  hasSyncedSnapshot: boolean;
}

export type CitizenAction =
  | { type: 'snapshot_loaded'; incidents: Incident[] }
  | { type: 'incident_created'; incident: Incident }
  | { type: 'incident_updated'; payload: IncidentUpdatedData }
  | { type: 'reset' };

export const INCIDENT_STATUS_RANK: Record<IncidentStatus, number> = {
  PENDING: 0,
  ASSIGNED: 1,
  ARRIVED: 2,
  RESOLVED: 3,
};

export function createInitialCitizenState(): CitizenState {
  return {
    byId: {},
    orderedIds: [],
    hasSyncedSnapshot: false,
  };
}

function parseTimestampMs(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function compareIncidentsDesc(a: CitizenIncident, b: CitizenIncident): number {
  const aMs = parseTimestampMs(a.createdAt);
  const bMs = parseTimestampMs(b.createdAt);
  if (aMs !== null && bMs !== null && aMs !== bMs) {
    return bMs - aMs;
  }
  return b.incidentId - a.incidentId;
}

function sortIncidentIds(byId: Record<number, CitizenIncident>): number[] {
  return Object.values(byId)
    .sort(compareIncidentsDesc)
    .map((incident) => incident.incidentId);
}

function mergeCitizenIncident(
  existing: CitizenIncident | undefined,
  incoming: CitizenIncident,
): CitizenIncident {
  if (!existing) {
    return incoming;
  }

  const existingRank = INCIDENT_STATUS_RANK[existing.status];
  const incomingRank = INCIDENT_STATUS_RANK[incoming.status];
  const nextStatus = incomingRank > existingRank ? incoming.status : existing.status;

  return {
    incidentId: existing.incidentId,
    citizenId: existing.citizenId,
    lat: existing.lat,
    lon: existing.lon,
    severity: existing.severity,
    description: existing.description ?? incoming.description,
    createdAt: existing.createdAt ?? incoming.createdAt,
    status: nextStatus,
    operatorId: existing.operatorId ?? incoming.operatorId,
    assignedAt: existing.assignedAt ?? incoming.assignedAt,
    arrivedAt: existing.arrivedAt ?? incoming.arrivedAt,
    resolvedAt: existing.resolvedAt ?? incoming.resolvedAt,
  };
}

function fromIncidentUpdate(payload: IncidentUpdatedData): CitizenIncident {
  return {
    incidentId: payload.incidentId,
    citizenId: payload.citizenId,
    lat: payload.lat,
    lon: payload.lon,
    severity: payload.severity,
    description: null,
    createdAt: null,
    status: payload.status,
    operatorId: payload.operatorId,
    assignedAt: payload.assignedAt,
    arrivedAt: payload.arrivedAt,
    resolvedAt: payload.resolvedAt,
  };
}

export function citizenReducer(state: CitizenState, action: CitizenAction): CitizenState {
  switch (action.type) {
    case 'snapshot_loaded': {
      const nextById: Record<number, CitizenIncident> = { ...state.byId };
      for (const incident of action.incidents) {
        nextById[incident.incidentId] = mergeCitizenIncident(
          nextById[incident.incidentId],
          incident,
        );
      }
      return {
        byId: nextById,
        orderedIds: sortIncidentIds(nextById),
        hasSyncedSnapshot: true,
      };
    }

    case 'incident_created': {
      const { incident } = action;
      const nextById: Record<number, CitizenIncident> = {
        ...state.byId,
        [incident.incidentId]: mergeCitizenIncident(state.byId[incident.incidentId], incident),
      };
      return {
        ...state,
        byId: nextById,
        orderedIds: sortIncidentIds(nextById),
      };
    }

    case 'incident_updated': {
      const incoming = fromIncidentUpdate(action.payload);
      const nextById: Record<number, CitizenIncident> = {
        ...state.byId,
        [incoming.incidentId]: mergeCitizenIncident(state.byId[incoming.incidentId], incoming),
      };
      return {
        ...state,
        byId: nextById,
        orderedIds: sortIncidentIds(nextById),
      };
    }

    case 'reset': {
      return createInitialCitizenState();
    }
  }
}

export function selectOrderedIncidents(state: CitizenState): CitizenIncident[] {
  return state.orderedIds
    .map((id) => state.byId[id])
    .filter((incident): incident is CitizenIncident => incident !== undefined);
}
