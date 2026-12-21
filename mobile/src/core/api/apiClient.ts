import {
  ActiveAssignment,
  ApiError,
  AuthResponse,
  CoordinatesPayload,
  HealthCheckResult,
  Incident,
  IncidentStatus,
  LoginPayload,
  OperatorDuty,
  OperatorDutyStatus,
  ReportIncidentPayload,
  SignupPayload,
} from './types';

const DEFAULT_TIMEOUT_MS = 10_000;
const HEALTH_TIMEOUT_MS = 4_000;
const PUBLIC_AUTH_PATHS = new Set(['/api/auth/login', '/api/auth/signup', '/actuator/health']);

interface RawErrorBody {
  status?: unknown;
  error?: unknown;
  timestamp?: unknown;
}

interface RawOperatorDutyResponse {
  operatorId: number;
  dutyStatus: OperatorDutyStatus;
  latitude: number | null;
  longitude: number | null;
  updatedAt: string | null;
}

interface RawAssignmentResponse {
  assignmentId: number;
  incidentId: number;
  operatorId: number;
  incidentStatus: IncidentStatus;
  operatorStatus: OperatorDutyStatus | null;
  assignedAt: string;
  arrivedAt: string | null;
  resolvedAt: string | null;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  getBaseUrl: () => string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
  fetchImpl?: FetchLike;
}

export interface ApiClient {
  checkHealth: (baseUrl: string) => Promise<HealthCheckResult>;
  login: (payload: LoginPayload) => Promise<AuthResponse>;
  signup: (payload: SignupPayload) => Promise<AuthResponse>;
  getMyIncidents: () => Promise<Incident[]>;
  getIncident: (incidentId: number) => Promise<Incident>;
  reportIncident: (payload: ReportIncidentPayload) => Promise<Incident>;
  getOperatorDuty: () => Promise<OperatorDuty>;
  goOnDuty: (coords: CoordinatesPayload) => Promise<OperatorDuty>;
  goOffDuty: () => Promise<OperatorDuty>;
  updateOperatorLocation: (coords: CoordinatesPayload) => Promise<OperatorDuty>;
  getActiveAssignment: () => Promise<ActiveAssignment>;
  markArrived: (assignmentId: number) => Promise<ActiveAssignment>;
  markResolved: (assignmentId: number) => Promise<ActiveAssignment>;
}

function normalizeOperatorDuty(raw: RawOperatorDutyResponse): OperatorDuty {
  return {
    operatorId: raw.operatorId,
    dutyStatus: raw.dutyStatus,
    lat: raw.latitude ?? null,
    lon: raw.longitude ?? null,
    updatedAt: raw.updatedAt ?? null,
  };
}

function normalizeAssignment(raw: RawAssignmentResponse): ActiveAssignment {
  return {
    assignmentId: raw.assignmentId,
    incidentId: raw.incidentId,
    operatorId: raw.operatorId,
    status: raw.incidentStatus,
    operatorStatus: raw.operatorStatus ?? null,
    assignedAt: raw.assignedAt,
    arrivedAt: raw.arrivedAt ?? null,
    resolvedAt: raw.resolvedAt ?? null,
  };
}

function parseErrorPayload(rawText: string, status: number): { message: string; timestamp: string | null } {
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as RawErrorBody;
      const message =
        typeof parsed.error === 'string' && parsed.error.trim().length > 0
          ? parsed.error
          : `Request failed with HTTP ${status}`;
      const timestamp = typeof parsed.timestamp === 'string' ? parsed.timestamp : null;
      return { message, timestamp };
    } catch {
      return { message: `Request failed with HTTP ${status}`, timestamp: null };
    }
  }
  return { message: `Request failed with HTTP ${status}`, timestamp: null };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const fetchFn = options.fetchImpl ?? fetch;
  let lastUnauthorizedToken: string | null = null;

  async function requestJson<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    opts?: {
      body?: unknown;
      baseUrlOverride?: string;
      timeoutMs?: number;
      requireStatus200?: boolean;
    },
  ): Promise<T> {
    const baseUrl = (opts?.baseUrlOverride ?? options.getBaseUrl()).replace(/\/+$/, '');
    const isPublic = PUBLIC_AUTH_PATHS.has(path);
    const token = isPublic ? null : options.getToken();
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        throw new ApiError('TIMEOUT', 'Request timed out. Check server connectivity.');
      }
      throw new ApiError('NETWORK', 'Unable to reach server. Check your network connection and server address.');
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    const isOk = opts?.requireStatus200 ? response.status === 200 : response.ok;
    if (!isOk) {
      const { message, timestamp } = parseErrorPayload(rawText, response.status);
      if (response.status === 401 && !isPublic) {
        // Deduplicate concurrent 401 bursts for the same JWT so logout/notice runs once.
        const dedupeKey = token ?? '__unauthenticated__';
        if (lastUnauthorizedToken !== dedupeKey) {
          lastUnauthorizedToken = dedupeKey;
          options.onUnauthorized?.();
        }
      }
      throw new ApiError('HTTP', message, response.status, timestamp);
    }

    if (!rawText) {
      throw new ApiError('PARSE', 'Server returned an empty JSON response.', response.status);
    }

    try {
      return JSON.parse(rawText) as T;
    } catch {
      throw new ApiError('PARSE', 'Server returned an invalid JSON response.', response.status);
    }
  }

  return {
    async checkHealth(baseUrl: string): Promise<HealthCheckResult> {
      const cleanBase = baseUrl.replace(/\/+$/, '');
      const data = await requestJson<{ status?: unknown }>('GET', '/actuator/health', {
        baseUrlOverride: cleanBase,
        timeoutMs: HEALTH_TIMEOUT_MS,
        requireStatus200: true,
      });
      if (typeof data !== 'object' || data === null || data.status !== 'UP') {
        const reported = typeof data?.status === 'string' ? data.status : 'UNKNOWN';
        throw new ApiError('HTTP', `Server health check returned status ${reported}.`, 200);
      }
      return { status: 'UP', baseUrl: cleanBase };
    },

    login(payload: LoginPayload): Promise<AuthResponse> {
      return requestJson<AuthResponse>('POST', '/api/auth/login', { body: payload });
    },

    signup(payload: SignupPayload): Promise<AuthResponse> {
      return requestJson<AuthResponse>('POST', '/api/auth/signup', { body: payload });
    },

    getMyIncidents(): Promise<Incident[]> {
      return requestJson<Incident[]>('GET', '/api/incidents/mine');
    },

    getIncident(incidentId: number): Promise<Incident> {
      return requestJson<Incident>('GET', `/api/incidents/${incidentId}`);
    },

    reportIncident(payload: ReportIncidentPayload): Promise<Incident> {
      return requestJson<Incident>('POST', '/api/incidents', { body: payload });
    },

    async getOperatorDuty(): Promise<OperatorDuty> {
      const raw = await requestJson<RawOperatorDutyResponse>('GET', '/api/operators/duty');
      return normalizeOperatorDuty(raw);
    },

    async goOnDuty(coords: CoordinatesPayload): Promise<OperatorDuty> {
      const raw = await requestJson<RawOperatorDutyResponse>('POST', '/api/operators/duty/on', { body: coords });
      return normalizeOperatorDuty(raw);
    },

    async goOffDuty(): Promise<OperatorDuty> {
      const raw = await requestJson<RawOperatorDutyResponse>('POST', '/api/operators/duty/off');
      return normalizeOperatorDuty(raw);
    },

    async updateOperatorLocation(coords: CoordinatesPayload): Promise<OperatorDuty> {
      const raw = await requestJson<RawOperatorDutyResponse>('PUT', '/api/operators/location', { body: coords });
      return normalizeOperatorDuty(raw);
    },

    async getActiveAssignment(): Promise<ActiveAssignment> {
      const raw = await requestJson<RawAssignmentResponse>('GET', '/api/operators/assignments/active');
      return normalizeAssignment(raw);
    },

    async markArrived(assignmentId: number): Promise<ActiveAssignment> {
      const raw = await requestJson<RawAssignmentResponse>(
        'POST',
        `/api/operators/assignments/${assignmentId}/arrive`,
      );
      return normalizeAssignment(raw);
    },

    async markResolved(assignmentId: number): Promise<ActiveAssignment> {
      const raw = await requestJson<RawAssignmentResponse>(
        'POST',
        `/api/operators/assignments/${assignmentId}/resolve`,
      );
      return normalizeAssignment(raw);
    },
  };
}
