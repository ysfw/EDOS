/// <reference types="jest" />

import {
  computeReconnectDelayMs,
  createWsClient,
  WebSocketCloseEventLike,
  WebSocketLike,
  WebSocketMessageEventLike,
} from '../realtime/wsClient';
import {
  parseWsEnvelope,
  WsCloseCode,
  WsConnectionStatus,
  WsServerEvent,
} from '../realtime/wsTypes';

class FakeWebSocket implements WebSocketLike {
  readonly url: string;
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: WebSocketCloseEventLike) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  emitOpen(): void {
    this.onopen?.({});
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  emitError(): void {
    this.onerror?.(new Error('transport error'));
  }

  emitClose(code: number, reason = ''): void {
    this.onclose?.({ code, reason });
  }
}

const CONNECTED_FRAME = JSON.stringify({
  v: 1,
  type: 'connected',
  timestamp: '2026-12-20T10:00:00.000Z',
  data: { userId: 12, role: 'OPERATOR' },
});

const ASSIGNMENT_FRAME = JSON.stringify({
  v: 1,
  type: 'assignment_pushed',
  timestamp: '2026-12-20T10:00:01.000Z',
  data: {
    assignmentId: 55,
    incidentId: 101,
    operatorId: 12,
    status: 'ASSIGNED',
    severity: 4,
    description: 'Collision near Corniche',
    lat: 31.2001,
    lon: 29.9187,
    assignedAt: '2026-12-20T10:00:01.000Z',
    arrivedAt: null,
    dispatchDistanceM: 243.16,
  },
});

const INCIDENT_UPDATED_FRAME = JSON.stringify({
  v: 1,
  type: 'incident_updated',
  timestamp: '2026-12-20T10:05:00.000Z',
  data: {
    incidentId: 101,
    citizenId: 42,
    status: 'ARRIVED',
    operatorId: 12,
    assignedAt: '2026-12-20T10:00:01.000Z',
    arrivedAt: '2026-12-20T10:05:00.000Z',
    resolvedAt: null,
    lat: 31.2001,
    lon: 29.9187,
    severity: 4,
  },
});

describe('wsTypes.parseWsEnvelope', () => {
  it('parses valid connected, assignment_pushed, and incident_updated frames', () => {
    expect(parseWsEnvelope(CONNECTED_FRAME)).toEqual({
      v: 1,
      type: 'connected',
      timestamp: '2026-12-20T10:00:00.000Z',
      data: { userId: 12, role: 'OPERATOR' },
    });

    expect(parseWsEnvelope(ASSIGNMENT_FRAME)).toEqual({
      v: 1,
      type: 'assignment_pushed',
      timestamp: '2026-12-20T10:00:01.000Z',
      data: {
        assignmentId: 55,
        incidentId: 101,
        operatorId: 12,
        status: 'ASSIGNED',
        severity: 4,
        description: 'Collision near Corniche',
        lat: 31.2001,
        lon: 29.9187,
        assignedAt: '2026-12-20T10:00:01.000Z',
        arrivedAt: null,
        dispatchDistanceM: 243.16,
      },
    });

    expect(parseWsEnvelope(INCIDENT_UPDATED_FRAME)).toEqual({
      v: 1,
      type: 'incident_updated',
      timestamp: '2026-12-20T10:05:00.000Z',
      data: {
        incidentId: 101,
        citizenId: 42,
        status: 'ARRIVED',
        operatorId: 12,
        assignedAt: '2026-12-20T10:00:01.000Z',
        arrivedAt: '2026-12-20T10:05:00.000Z',
        resolvedAt: null,
        lat: 31.2001,
        lon: 29.9187,
        severity: 4,
      },
    });
  });

  it('returns ignored for unrecognized event types with valid envelope', () => {
    const raw = JSON.stringify({
      v: 1,
      type: 'operator_locations_batch',
      timestamp: '2026-12-20T10:00:02.000Z',
      data: { updates: [] },
    });
    expect(parseWsEnvelope(raw)).toEqual({
      v: 1,
      type: 'ignored',
      timestamp: '2026-12-20T10:00:02.000Z',
      rawType: 'operator_locations_batch',
    });
  });

  it('returns null for wrong version, malformed JSON, or missing required fields', () => {
    expect(parseWsEnvelope('{invalid-json')).toBeNull();
    expect(parseWsEnvelope('null')).toBeNull();
    expect(parseWsEnvelope('[]')).toBeNull();
    expect(
      parseWsEnvelope(
        JSON.stringify({ v: 2, type: 'connected', timestamp: '2026-12-20T10:00:00Z', data: { userId: 1, role: 'CITIZEN' } }),
      ),
    ).toBeNull();
    expect(
      parseWsEnvelope(
        JSON.stringify({ v: 1, type: 'connected', timestamp: '2026-12-20T10:00:00Z', data: { userId: '1', role: 'CITIZEN' } }),
      ),
    ).toBeNull();
    expect(
      parseWsEnvelope(
        JSON.stringify({
          v: 1,
          type: 'assignment_pushed',
          timestamp: '2026-12-20T10:00:00Z',
          data: { assignmentId: 55, incidentId: 101 },
        }),
      ),
    ).toBeNull();
    expect(
      parseWsEnvelope(
        JSON.stringify({
          v: 1,
          type: 'incident_updated',
          timestamp: '2026-12-20T10:00:00Z',
          data: { incidentId: 101, status: 'PENDING' },
        }),
      ),
    ).toBeNull();
  });
});

describe('wsClient.computeReconnectDelayMs', () => {
  it('computes exact equal-jitter bounds across attempts 0..5 capped at 15000ms', () => {
    const expectedMin = [500, 1000, 2000, 4000, 7500, 7500];
    const expectedMax = [999, 1999, 3999, 7999, 14999, 14999];

    for (let attempt = 0; attempt <= 5; attempt += 1) {
      expect(computeReconnectDelayMs(attempt, 1000, 15000, () => 0)).toBe(expectedMin[attempt]);
      expect(computeReconnectDelayMs(attempt, 1000, 15000, () => 0.9999)).toBe(expectedMax[attempt]);
    }
  });
});

describe('wsClient', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function setup(overrides?: {
    wsUrl?: string;
    token?: string | null;
    expired?: boolean;
    randomValue?: number;
  }) {
    const sockets: FakeWebSocket[] = [];
    const events: Array<Exclude<WsServerEvent, { type: 'ignored' }>> = [];
    const statuses: WsConnectionStatus[] = [];
    let token: string | null = overrides && 'token' in overrides ? (overrides.token ?? null) : 'jwt-valid';
    let expired = overrides?.expired ?? false;
    const onSuperseded = jest.fn();
    const onAuthInvalid = jest.fn();

    const client = createWsClient({
      getWsUrl: () => overrides?.wsUrl ?? 'ws://192.168.1.10:8080/ws',
      getToken: () => token,
      isTokenExpired: () => expired,
      onEvent: (event) => events.push(event),
      onStatusChange: (next) => statuses.push(next),
      onSuperseded,
      onAuthInvalid,
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      randomFn: () => overrides?.randomValue ?? 0,
    });

    return {
      client,
      sockets,
      events,
      statuses,
      onSuperseded,
      onAuthInvalid,
      setToken: (next: string | null) => {
        token = next;
      },
      setExpired: (next: boolean) => {
        expired = next;
      },
    };
  }

  it('appends token query parameter cleanly without double ? and resets attempt only on connected envelope', () => {
    const { client, sockets, statuses } = setup({
      wsUrl: 'ws://192.168.1.10:8080/ws?client=mobile',
      token: 'a+b/c=1',
      randomValue: 0,
    });

    client.connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('ws://192.168.1.10:8080/ws?client=mobile&token=a%2Bb%2Fc%3D1');
    expect(client.getStatus()).toBe('connecting');

    // Bare onopen must NOT mark connected or reset attempt.
    sockets[0].emitOpen();
    expect(client.getStatus()).toBe('connecting');
    sockets[0].emitClose(WsCloseCode.ABNORMAL);
    expect(client.getStatus()).toBe('reconnecting');

    // Attempt 0 backoff (random=0) => 500ms.
    jest.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    // Second close after bare onopen (no connected frame) must use attempt 1 backoff => 1000ms.
    sockets[1].emitOpen();
    sockets[1].emitClose(WsCloseCode.ABNORMAL);
    jest.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    // Receiving the server connected envelope marks connected and resets attempt back to 0.
    sockets[2].emitMessage(CONNECTED_FRAME);
    expect(client.getStatus()).toBe('connected');
    expect(statuses[statuses.length - 1]).toBe('connected');

    sockets[2].emitClose(WsCloseCode.GOING_AWAY);
    jest.advanceTimersByTime(499);
    expect(sockets).toHaveLength(3);
    jest.advanceTimersByTime(1);
    expect(sockets).toHaveLength(4);
  });

  it('ignores stale onclose, onmessage, and onerror callbacks from replaced or disconnected sockets', () => {
    const { client, sockets, events } = setup();
    client.connect();
    const first = sockets[0];
    const staleOnMessage = first.onmessage;
    const staleOnError = first.onerror;
    const staleOnClose = first.onclose;

    client.disconnect();
    expect(client.getStatus()).toBe('disconnected');

    staleOnMessage?.({ data: ASSIGNMENT_FRAME });
    staleOnError?.(new Error('late error'));
    staleOnClose?.({ code: WsCloseCode.ABNORMAL });

    expect(events).toHaveLength(0);
    expect(client.getStatus()).toBe('disconnected');
    jest.advanceTimersByTime(30000);
    expect(sockets).toHaveLength(1);

    // Connect a fresh socket, then force reconnectNow() and fire stale callbacks from socket #2.
    client.connect();
    const second = sockets[1];
    const secondOnMessage = second.onmessage;
    const secondOnClose = second.onclose;

    client.reconnectNow();
    expect(sockets).toHaveLength(3);

    secondOnMessage?.({ data: ASSIGNMENT_FRAME });
    secondOnClose?.({ code: WsCloseCode.SUPERSEDED });
    expect(events).toHaveLength(0);
    expect(client.getStatus()).toBe('connecting');
  });

  it('handles close code 4001 as terminal superseded without retries', () => {
    const { client, sockets, onSuperseded } = setup();
    client.connect();
    sockets[0].emitMessage(CONNECTED_FRAME);
    sockets[0].emitClose(WsCloseCode.SUPERSEDED);

    expect(client.getStatus()).toBe('superseded');
    expect(onSuperseded).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60000);
    expect(sockets).toHaveLength(1);

    client.reconnectNow();
    expect(sockets).toHaveLength(1);
  });

  it('stops on 1006 with expired token and calls onAuthInvalid, but retries on 1006 with valid token', () => {
    const expiredSetup = setup({ expired: false });
    expiredSetup.client.connect();
    expiredSetup.setExpired(true);
    expiredSetup.sockets[0].emitClose(WsCloseCode.ABNORMAL);

    expect(expiredSetup.client.getStatus()).toBe('disconnected');
    expect(expiredSetup.onAuthInvalid).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60000);
    expect(expiredSetup.sockets).toHaveLength(1);

    const validSetup = setup({ expired: false, randomValue: 0 });
    validSetup.client.connect();
    validSetup.sockets[0].emitClose(WsCloseCode.ABNORMAL);

    expect(validSetup.client.getStatus()).toBe('reconnecting');
    expect(validSetup.onAuthInvalid).not.toHaveBeenCalled();
    jest.advanceTimersByTime(500);
    expect(validSetup.sockets).toHaveLength(2);
  });

  it('retries with backoff on close codes 4002, 1001, and 1013', () => {
    for (const code of [
      WsCloseCode.SLOW_CONSUMER,
      WsCloseCode.GOING_AWAY,
      WsCloseCode.TRY_AGAIN_LATER,
    ]) {
      const { client, sockets } = setup({ randomValue: 0 });
      client.connect();
      sockets[0].emitMessage(CONNECTED_FRAME);
      sockets[0].emitClose(code);

      expect(client.getStatus()).toBe('reconnecting');
      jest.advanceTimersByTime(500);
      expect(sockets).toHaveLength(2);
    }
  });

  it('cancels pending retry timer on disconnect() and reconnectNow()', () => {
    const disconnectRun = setup({ randomValue: 0 });
    disconnectRun.client.connect();
    disconnectRun.sockets[0].emitClose(WsCloseCode.GOING_AWAY);
    disconnectRun.client.disconnect();

    jest.advanceTimersByTime(60000);
    expect(disconnectRun.sockets).toHaveLength(1);

    const reconnectRun = setup({ randomValue: 0 });
    reconnectRun.client.connect();
    reconnectRun.sockets[0].emitClose(WsCloseCode.GOING_AWAY);
    expect(reconnectRun.sockets).toHaveLength(1);

    reconnectRun.client.reconnectNow();
    expect(reconnectRun.sockets).toHaveLength(2);

    // Advancing past the original 500ms timer must not open a third overlapping socket.
    jest.advanceTimersByTime(1000);
    expect(reconnectRun.sockets).toHaveLength(2);
  });

  it('ensureConnected resolves on connected envelope and rejects on disconnect or 4001', async () => {
    const okRun = setup();
    const waitOk = okRun.client.ensureConnected(5000);
    expect(okRun.sockets).toHaveLength(1);
    okRun.sockets[0].emitMessage(CONNECTED_FRAME);
    await expect(waitOk).resolves.toBeUndefined();
    await expect(okRun.client.ensureConnected(5000)).resolves.toBeUndefined();

    const disconnectRun = setup();
    const waitDisconnect = disconnectRun.client.ensureConnected(5000);
    disconnectRun.client.disconnect();
    await expect(waitDisconnect).rejects.toThrow(/disconnected/i);

    const supersededRun = setup();
    const waitSuperseded = supersededRun.client.ensureConnected(5000);
    supersededRun.sockets[0].emitClose(WsCloseCode.SUPERSEDED);
    await expect(waitSuperseded).rejects.toThrow(/superseded/i);
    await expect(supersededRun.client.ensureConnected(5000)).rejects.toThrow(/superseded/i);
  });
});
