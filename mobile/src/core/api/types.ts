import type { MobileRole, UserRole } from '../auth/sessionStorage';

export type ApiErrorKind = 'HTTP' | 'NETWORK' | 'TIMEOUT' | 'PARSE';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly timestamp: string | null;

  constructor(
    kind: ApiErrorKind,
    message: string,
    status: number | null = null,
    timestamp: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.timestamp = timestamp;
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

export interface AuthResponse {
  token: string;
  userId: number;
  fullName: string;
  email: string;
  role: UserRole;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface SignupPayload {
  fullName: string;
  email: string;
  password: string;
  role: MobileRole;
}

export type IncidentStatus = 'PENDING' | 'ASSIGNED' | 'ARRIVED' | 'RESOLVED';

export interface Incident {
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

export type OperatorDutyStatus = 'OFF_DUTY' | 'AVAILABLE' | 'ON_MISSION';

export interface OperatorDuty {
  operatorId: number;
  dutyStatus: OperatorDutyStatus;
  lat: number | null;
  lon: number | null;
  updatedAt: string | null;
}

export interface ActiveAssignment {
  assignmentId: number;
  incidentId: number;
  operatorId: number;
  status: IncidentStatus;
  operatorStatus: OperatorDutyStatus | null;
  assignedAt: string;
  arrivedAt: string | null;
  resolvedAt: string | null;
}

export interface ReportIncidentPayload {
  lat: number;
  lon: number;
  severity: number;
  description: string;
}

export interface CoordinatesPayload {
  lat: number;
  lon: number;
}

export interface HealthCheckResult {
  status: 'UP';
  baseUrl: string;
}
