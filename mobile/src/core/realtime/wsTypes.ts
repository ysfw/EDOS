export const WsCloseCode = {
  NORMAL: 1000,
  GOING_AWAY: 1001,
  ABNORMAL: 1006,
  INTERNAL_ERROR: 1011,
  TRY_AGAIN_LATER: 1013,
  SUPERSEDED: 4001,
  SLOW_CONSUMER: 4002,
  SESSION_NOT_RELIABLE: 4500,
} as const;

export type WsConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'reconnecting'
  | 'connected'
  | 'superseded';

export interface ConnectedData {
  userId: number;
  role: 'CITIZEN' | 'OPERATOR' | 'ADMIN';
}

export interface AssignmentPushedData {
  assignmentId: number;
  incidentId: number;
  operatorId: number;
  status: 'ASSIGNED' | 'ARRIVED';
  severity: number;
  description: string;
  lat: number;
  lon: number;
  assignedAt: string;
  arrivedAt: string | null;
  dispatchDistanceM: number | null;
}

export interface IncidentUpdatedData {
  incidentId: number;
  citizenId: number;
  status: 'ASSIGNED' | 'ARRIVED' | 'RESOLVED';
  operatorId: number;
  assignedAt: string;
  arrivedAt: string | null;
  resolvedAt: string | null;
  lat: number;
  lon: number;
  severity: number;
}

export type WsServerEvent =
  | {
      v: 1;
      timestamp: string;
      type: 'connected';
      data: ConnectedData;
    }
  | {
      v: 1;
      timestamp: string;
      type: 'assignment_pushed';
      data: AssignmentPushedData;
    }
  | {
      v: 1;
      timestamp: string;
      type: 'incident_updated';
      data: IncidentUpdatedData;
    }
  | {
      v: 1;
      timestamp: string;
      type: 'ignored';
      rawType: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function parseConnectedData(data: Record<string, unknown>): ConnectedData | null {
  if (!isFiniteNumber(data.userId)) {
    return null;
  }
  if (data.role !== 'CITIZEN' && data.role !== 'OPERATOR' && data.role !== 'ADMIN') {
    return null;
  }
  return {
    userId: data.userId,
    role: data.role,
  };
}

function parseAssignmentPushedData(data: Record<string, unknown>): AssignmentPushedData | null {
  if (
    !isFiniteNumber(data.assignmentId) ||
    !isFiniteNumber(data.incidentId) ||
    !isFiniteNumber(data.operatorId) ||
    (data.status !== 'ASSIGNED' && data.status !== 'ARRIVED') ||
    !isFiniteNumber(data.severity) ||
    typeof data.description !== 'string' ||
    !isFiniteNumber(data.lat) ||
    !isFiniteNumber(data.lon) ||
    typeof data.assignedAt !== 'string' ||
    !isNullableString(data.arrivedAt) ||
    !isNullableFiniteNumber(data.dispatchDistanceM)
  ) {
    return null;
  }

  return {
    assignmentId: data.assignmentId,
    incidentId: data.incidentId,
    operatorId: data.operatorId,
    status: data.status,
    severity: data.severity,
    description: data.description,
    lat: data.lat,
    lon: data.lon,
    assignedAt: data.assignedAt,
    arrivedAt: data.arrivedAt,
    dispatchDistanceM: data.dispatchDistanceM,
  };
}

function parseIncidentUpdatedData(data: Record<string, unknown>): IncidentUpdatedData | null {
  if (
    !isFiniteNumber(data.incidentId) ||
    !isFiniteNumber(data.citizenId) ||
    (data.status !== 'ASSIGNED' && data.status !== 'ARRIVED' && data.status !== 'RESOLVED') ||
    !isFiniteNumber(data.operatorId) ||
    typeof data.assignedAt !== 'string' ||
    !isNullableString(data.arrivedAt) ||
    !isNullableString(data.resolvedAt) ||
    !isFiniteNumber(data.lat) ||
    !isFiniteNumber(data.lon) ||
    !isFiniteNumber(data.severity)
  ) {
    return null;
  }

  return {
    incidentId: data.incidentId,
    citizenId: data.citizenId,
    status: data.status,
    operatorId: data.operatorId,
    assignedAt: data.assignedAt,
    arrivedAt: data.arrivedAt,
    resolvedAt: data.resolvedAt,
    lat: data.lat,
    lon: data.lon,
    severity: data.severity,
  };
}

export function parseWsEnvelope(raw: string): WsServerEvent | null {
  if (typeof raw !== 'string') {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }
  if (parsed.v !== 1 || typeof parsed.type !== 'string' || parsed.type.length === 0) {
    return null;
  }
  if (typeof parsed.timestamp !== 'string' || parsed.timestamp.length === 0) {
    return null;
  }
  if (!isRecord(parsed.data)) {
    return null;
  }

  if (parsed.type === 'connected') {
    const data = parseConnectedData(parsed.data);
    return data ? { v: 1, timestamp: parsed.timestamp, type: 'connected', data } : null;
  }

  if (parsed.type === 'assignment_pushed') {
    const data = parseAssignmentPushedData(parsed.data);
    return data ? { v: 1, timestamp: parsed.timestamp, type: 'assignment_pushed', data } : null;
  }

  if (parsed.type === 'incident_updated') {
    const data = parseIncidentUpdatedData(parsed.data);
    return data ? { v: 1, timestamp: parsed.timestamp, type: 'incident_updated', data } : null;
  }

  return {
    v: 1,
    timestamp: parsed.timestamp,
    type: 'ignored',
    rawType: parsed.type,
  };
}
