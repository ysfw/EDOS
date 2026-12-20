export type IncidentStatus = 'PENDING' | 'ASSIGNED' | 'ARRIVED' | 'RESOLVED';
export type DutyStatus = 'OFF_DUTY' | 'AVAILABLE' | 'ON_MISSION';

export interface AuthResponse {
  token: string;
  userId: number;
  fullName: string;
  email: string;
  role: string;
}

export interface IncidentItem {
  incidentId: number;
  citizenId: number;
  lat: number;
  lon: number;
  severity: number;
  description: string;
  status: IncidentStatus;
  createdAt: string;
  operatorId: number | null;
  assignedAt: string | null;
  arrivedAt: string | null;
  resolvedAt: string | null;
}

export interface OperatorItem {
  operatorId: number;
  fullName: string;
  dutyStatus: DutyStatus;
  lat: number | null;
  lon: number | null;
  locationUpdatedAt: string | null;
  activeIncidentId: number | null;
}

export interface AdminStats {
  windowMinutes: number;
  totalIncidents: number;
  incidentsPerHour: number;
  avgResponseTimeSec: number | null;
  minResponseTimeSec: number | null;
  maxResponseTimeSec: number | null;
  avgDispatchLatencySec: number | null;
  totalOperators: number;
  availableOperators: number;
  onMissionOperators: number;
  offDutyOperators: number;
  utilizationPct: number;
}

export interface WsEnvelope<T = unknown> {
  v: number;
  type: string;
  timestamp: string;
  data: T;
}

export interface IncidentCreatedPayload {
  incidentId: number;
  citizenId: number;
  lat: number;
  lon: number;
  severity: number;
  description: string;
  status: IncidentStatus;
  createdAt: string;
}

export interface IncidentUpdatedPayload {
  incidentId: number;
  citizenId: number;
  status: IncidentStatus;
  operatorId: number | null;
  assignedAt: string | null;
  arrivedAt: string | null;
  resolvedAt: string | null;
  lat: number;
  lon: number;
  severity: number;
}

export interface OperatorStatusChangedPayload {
  operatorId: number;
  dutyStatus: DutyStatus;
  lat: number | null;
  lon: number | null;
  activeIncidentId: number | null;
  updatedAt: string | null;
}

export interface OperatorLocationItem {
  operatorId: number;
  lat: number;
  lon: number;
  updatedAt: string;
}

export interface OperatorLocationsBatchPayload {
  updates: OperatorLocationItem[];
}
