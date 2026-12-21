/// <reference types="jest" />

import { createApiClient, FetchLike } from '../api/apiClient';
import { ApiError } from '../api/types';

function mockJsonResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

describe('apiClient', () => {
  it('normalizes latitude/longitude to lat/lon for getOperatorDuty including null values', async () => {
    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          operatorId: 12,
          dutyStatus: 'AVAILABLE',
          latitude: 31.2001,
          longitude: 29.9187,
          updatedAt: '2026-12-20T10:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          operatorId: 12,
          dutyStatus: 'OFF_DUTY',
          latitude: null,
          longitude: null,
          updatedAt: null,
        }),
      );

    const client = createApiClient({
      getBaseUrl: () => 'http://192.168.1.10:8080',
      getToken: () => 'jwt-op-1',
      fetchImpl: fetchMock,
    });

    await expect(client.getOperatorDuty()).resolves.toEqual({
      operatorId: 12,
      dutyStatus: 'AVAILABLE',
      lat: 31.2001,
      lon: 29.9187,
      updatedAt: '2026-12-20T10:00:00Z',
    });

    await expect(client.getOperatorDuty()).resolves.toEqual({
      operatorId: 12,
      dutyStatus: 'OFF_DUTY',
      lat: null,
      lon: null,
      updatedAt: null,
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://192.168.1.10:8080/api/operators/duty',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer jwt-op-1' }),
      }),
    );
  });

  it('normalizes incidentStatus to status for getActiveAssignment, markArrived, and markResolved', async () => {
    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          assignmentId: 55,
          incidentId: 101,
          operatorId: 12,
          incidentStatus: 'ASSIGNED',
          operatorStatus: 'ON_MISSION',
          assignedAt: '2026-12-20T10:00:00Z',
          arrivedAt: null,
          resolvedAt: null,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          assignmentId: 55,
          incidentId: 101,
          operatorId: 12,
          incidentStatus: 'ARRIVED',
          operatorStatus: null,
          assignedAt: '2026-12-20T10:00:00Z',
          arrivedAt: '2026-12-20T10:05:00Z',
          resolvedAt: null,
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse(200, {
          assignmentId: 55,
          incidentId: 101,
          operatorId: 12,
          incidentStatus: 'RESOLVED',
          operatorStatus: 'AVAILABLE',
          assignedAt: '2026-12-20T10:00:00Z',
          arrivedAt: '2026-12-20T10:05:00Z',
          resolvedAt: '2026-12-20T10:12:00Z',
        }),
      );

    const client = createApiClient({
      getBaseUrl: () => 'http://localhost:8080',
      getToken: () => 'jwt-op-1',
      fetchImpl: fetchMock,
    });

    await expect(client.getActiveAssignment()).resolves.toEqual({
      assignmentId: 55,
      incidentId: 101,
      operatorId: 12,
      status: 'ASSIGNED',
      operatorStatus: 'ON_MISSION',
      assignedAt: '2026-12-20T10:00:00Z',
      arrivedAt: null,
      resolvedAt: null,
    });

    await expect(client.markArrived(55)).resolves.toEqual({
      assignmentId: 55,
      incidentId: 101,
      operatorId: 12,
      status: 'ARRIVED',
      operatorStatus: null,
      assignedAt: '2026-12-20T10:00:00Z',
      arrivedAt: '2026-12-20T10:05:00Z',
      resolvedAt: null,
    });

    await expect(client.markResolved(55)).resolves.toEqual({
      assignmentId: 55,
      incidentId: 101,
      operatorId: 12,
      status: 'RESOLVED',
      operatorStatus: 'AVAILABLE',
      assignedAt: '2026-12-20T10:00:00Z',
      arrivedAt: '2026-12-20T10:05:00Z',
      resolvedAt: '2026-12-20T10:12:00Z',
    });
  });

  it('parses both timestamped and security error JSON payloads into ApiError', async () => {
    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(
        mockJsonResponse(409, {
          status: 409,
          error: 'Cannot go off duty while currently ON_MISSION',
          timestamp: '2026-12-20T10:15:00Z',
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse(403, {
          status: 403,
          error: 'Forbidden',
        }),
      );

    const client = createApiClient({
      getBaseUrl: () => 'http://localhost:8080',
      getToken: () => 'jwt-1',
      fetchImpl: fetchMock,
    });

    await expect(client.goOffDuty()).rejects.toMatchObject({
      kind: 'HTTP',
      status: 409,
      message: 'Cannot go off duty while currently ON_MISSION',
      timestamp: '2026-12-20T10:15:00Z',
    });

    await expect(client.getOperatorDuty()).rejects.toMatchObject({
      kind: 'HTTP',
      status: 403,
      message: 'Forbidden',
      timestamp: null,
    });
  });

  it('invokes onUnauthorized once per active token on authenticated 401 and skips login 401', async () => {
    const onUnauthorized = jest.fn();
    let activeToken: string | null = 'jwt-expired-1';

    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(mockJsonResponse(401, { status: 401, error: 'Invalid email or password' }))
      .mockResolvedValueOnce(mockJsonResponse(401, { status: 401, error: 'Unauthorized' }))
      .mockResolvedValueOnce(mockJsonResponse(401, { status: 401, error: 'Unauthorized' }))
      .mockResolvedValueOnce(mockJsonResponse(401, { status: 401, error: 'Unauthorized' }));

    const client = createApiClient({
      getBaseUrl: () => 'http://localhost:8080',
      getToken: () => activeToken,
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    await expect(
      client.login({ email: 'citizen.0001@edos.alex.eg', password: 'wrong' }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(client.getMyIncidents()).rejects.toMatchObject({ kind: 'HTTP', status: 401 });
    await expect(client.getMyIncidents()).rejects.toMatchObject({ kind: 'HTTP', status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    activeToken = 'jwt-expired-2';
    await expect(client.getMyIncidents()).rejects.toMatchObject({ kind: 'HTTP', status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });

  it('requires HTTP 200 and status UP for checkHealth', async () => {
    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(mockJsonResponse(200, { status: 'UP' }))
      .mockResolvedValueOnce(mockJsonResponse(200, { status: 'DOWN' }))
      .mockResolvedValueOnce(mockJsonResponse(503, { status: 'DOWN' }));

    const client = createApiClient({
      getBaseUrl: () => 'http://localhost:8080',
      getToken: () => null,
      fetchImpl: fetchMock,
    });

    await expect(client.checkHealth('http://192.168.1.25:8080/')).resolves.toEqual({
      status: 'UP',
      baseUrl: 'http://192.168.1.25:8080',
    });

    await expect(client.checkHealth('http://192.168.1.25:8080')).rejects.toMatchObject({
      kind: 'HTTP',
      status: 200,
    });

    await expect(client.checkHealth('http://192.168.1.25:8080')).rejects.toMatchObject({
      kind: 'HTTP',
      status: 503,
    });
  });

  it('maps AbortError to ApiError with kind TIMEOUT', async () => {
    const abortError = new Error('The operation was aborted.');
    abortError.name = 'AbortError';

    const fetchMock = jest
      .fn<ReturnType<FetchLike>, Parameters<FetchLike>>()
      .mockRejectedValueOnce(abortError);

    const client = createApiClient({
      getBaseUrl: () => 'http://localhost:8080',
      getToken: () => 'jwt-1',
      fetchImpl: fetchMock,
    });

    await expect(client.getMyIncidents()).rejects.toMatchObject({
      kind: 'TIMEOUT',
      status: null,
    });
  });
});
