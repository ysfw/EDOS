import { parseWsEnvelope, WsCloseCode, WsConnectionStatus, WsServerEvent } from './wsTypes';

const DEFAULT_BASE_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 15000;
const DEFAULT_ENSURE_TIMEOUT_MS = 8000;

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface WebSocketMessageEventLike {
  data: unknown;
}

export interface WebSocketCloseEventLike {
  code: number;
  reason?: string;
}

export interface WebSocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: WebSocketMessageEventLike) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: WebSocketCloseEventLike) => void) | null;
  close: (code?: number, reason?: string) => void;
}

export type SessionValidationResult = 'valid' | 'invalid' | 'unknown';

export interface WsClientOptions {
  getWsUrl: () => string;
  getToken: () => string | null;
  isTokenExpired: (token: string) => boolean;
  validateSession?: () => Promise<SessionValidationResult>;
  onEvent: (event: Exclude<WsServerEvent, { type: 'ignored' }>) => void;
  onStatusChange: (status: WsConnectionStatus) => void;
  onSuperseded: () => void;
  onAuthInvalid: () => void;
  createWebSocket?: (url: string) => WebSocketLike;
  randomFn?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeoutFn?: (id: TimerHandle) => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface WsClient {
  connect: () => void;
  disconnect: () => void;
  reconnectNow: () => void;
  ensureConnected: (timeoutMs?: number) => Promise<void>;
  getStatus: () => WsConnectionStatus;
}

interface ConnectionWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timerId: TimerHandle;
}

export function computeReconnectDelayMs(
  attempt: number,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  maxDelayMs = DEFAULT_MAX_DELAY_MS,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, attempt);
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** safeAttempt);
  const rawRand = randomFn();
  // Clamp to [0, 1) so equal jitter stays strictly within [floor(cap / 2), cap).
  const clampedRand = Number.isFinite(rawRand)
    ? Math.min(Math.max(rawRand, 0), 1 - Number.EPSILON)
    : 0;
  return Math.floor(cap / 2 + clampedRand * (cap / 2));
}

function buildAuthenticatedWsUrl(baseWsUrl: string, token: string): string {
  const encoded = encodeURIComponent(token);
  if (baseWsUrl.includes('?')) {
    const separator = baseWsUrl.endsWith('?') || baseWsUrl.endsWith('&') ? '' : '&';
    return `${baseWsUrl}${separator}token=${encoded}`;
  }
  return `${baseWsUrl}?token=${encoded}`;
}

function defaultCreateWebSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

export function createWsClient(options: WsClientOptions): WsClient {
  const createSocket = options.createWebSocket ?? defaultCreateWebSocket;
  const randomFn = options.randomFn ?? Math.random;
  const setTimeoutFn = options.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id: TimerHandle) => clearTimeout(id));
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

  let status: WsConnectionStatus = 'disconnected';
  let activeSocket: WebSocketLike | null = null;
  let generation = 0;
  let attempt = 0;
  let retryTimerId: TimerHandle | null = null;
  let manualDisconnect = false;
  let waiters: ConnectionWaiter[] = [];
  let consecutivePreOpen1006 = 0;
  let validationInFlight = false;

  function setStatus(next: WsConnectionStatus): void {
    if (status === next) {
      return;
    }
    status = next;
    options.onStatusChange(next);
  }

  function clearRetryTimer(): void {
    if (retryTimerId !== null) {
      clearTimeoutFn(retryTimerId);
      retryTimerId = null;
    }
  }

  function resolveWaiters(): void {
    if (waiters.length === 0) {
      return;
    }
    const pending = waiters;
    waiters = [];
    for (const waiter of pending) {
      clearTimeoutFn(waiter.timerId);
      waiter.resolve();
    }
  }

  function rejectWaiters(message: string): void {
    if (waiters.length === 0) {
      return;
    }
    const pending = waiters;
    waiters = [];
    const error = new Error(message);
    for (const waiter of pending) {
      clearTimeoutFn(waiter.timerId);
      waiter.reject(error);
    }
  }

  function detachAndCloseActiveSocket(code: number, reason: string): void {
    const socket = activeSocket;
    activeSocket = null;
    if (!socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(code, reason);
    } catch {
      return;
    }
  }

  function scheduleReconnect(): void {
    clearRetryTimer();
    setStatus('reconnecting');
    const delayMs = computeReconnectDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn);
    attempt += 1;
    const scheduledGen = generation;
    retryTimerId = setTimeoutFn(() => {
      retryTimerId = null;
      if (manualDisconnect || status === 'superseded' || scheduledGen !== generation) {
        return;
      }
      openSocket();
    }, delayMs);
  }

  function openSocket(): void {
    clearRetryTimer();

    const token = options.getToken();
    if (!token || options.isTokenExpired(token)) {
      generation += 1;
      detachAndCloseActiveSocket(WsCloseCode.NORMAL, 'Auth invalid');
      setStatus('disconnected');
      rejectWaiters('WebSocket authentication token is missing or expired.');
      options.onAuthInvalid();
      return;
    }

    // Invalidate any lingering previous socket before creating a replacement.
    generation += 1;
    detachAndCloseActiveSocket(WsCloseCode.NORMAL, 'Replacing socket');

    const gen = generation;
    setStatus(attempt > 0 ? 'reconnecting' : 'connecting');

    const url = buildAuthenticatedWsUrl(options.getWsUrl(), token);
    let ws: WebSocketLike;
    try {
      ws = createSocket(url);
    } catch {
      if (!manualDisconnect) {
        scheduleReconnect();
      }
      return;
    }

    activeSocket = ws;
    let receivedConnectedEnvelope = false;

    ws.onopen = () => {
      if (ws !== activeSocket || gen !== generation) {
        return;
      }
      // Wait for the server's `connected` envelope before entering `connected` or resetting `attempt`.
    };

    ws.onmessage = (event) => {
      if (ws !== activeSocket || gen !== generation) {
        return;
      }
      if (typeof event.data !== 'string') {
        return;
      }
      const parsed = parseWsEnvelope(event.data);
      if (!parsed || parsed.type === 'ignored') {
        return;
      }
      if (parsed.type === 'connected') {
        receivedConnectedEnvelope = true;
        consecutivePreOpen1006 = 0;
        attempt = 0;
        setStatus('connected');
        resolveWaiters();
        options.onEvent(parsed);
        return;
      }
      options.onEvent(parsed);
    };

    ws.onerror = () => {
      if (ws !== activeSocket || gen !== generation) {
        return;
      }
    };

    ws.onclose = (event) => {
      if (ws !== activeSocket || gen !== generation) {
        return;
      }

      activeSocket = null;
      generation += 1;

      if (manualDisconnect) {
        consecutivePreOpen1006 = 0;
        clearRetryTimer();
        setStatus('disconnected');
        rejectWaiters('WebSocket disconnected.');
        return;
      }

      if (event.code === WsCloseCode.SUPERSEDED) {
        consecutivePreOpen1006 = 0;
        clearRetryTimer();
        setStatus('superseded');
        rejectWaiters('WebSocket session was superseded by another device.');
        options.onSuperseded();
        return;
      }

      if (event.code === WsCloseCode.ABNORMAL) {
        const currentToken = options.getToken();
        if (!currentToken || options.isTokenExpired(currentToken)) {
          consecutivePreOpen1006 = 0;
          clearRetryTimer();
          setStatus('disconnected');
          rejectWaiters('WebSocket authentication token expired.');
          options.onAuthInvalid();
          return;
        }

        if (receivedConnectedEnvelope) {
          consecutivePreOpen1006 = 0;
        } else {
          consecutivePreOpen1006 += 1;
        }

        scheduleReconnect();

        // Probe REST auth on repeated pre-open 1006 drops so server-rejected non-expired JWTs exit reconnecting.
        if (
          !receivedConnectedEnvelope &&
          consecutivePreOpen1006 >= 2 &&
          consecutivePreOpen1006 % 2 === 0 &&
          !validationInFlight &&
          options.validateSession
        ) {
          const probeGen = generation;
          validationInFlight = true;
          let probePromise: Promise<SessionValidationResult>;
          try {
            probePromise = options.validateSession();
          } catch {
            validationInFlight = false;
            return;
          }

          void probePromise
            .then((result) => {
              if (
                result !== 'invalid' ||
                probeGen !== generation ||
                manualDisconnect ||
                status === 'connected'
              ) {
                return;
              }
              consecutivePreOpen1006 = 0;
              clearRetryTimer();
              generation += 1;
              detachAndCloseActiveSocket(WsCloseCode.NORMAL, 'Auth invalid');
              setStatus('disconnected');
              rejectWaiters('WebSocket authentication token was rejected by the server.');
              options.onAuthInvalid();
            })
            .catch(() => undefined)
            .finally(() => {
              validationInFlight = false;
            });
        }
        return;
      }

      consecutivePreOpen1006 = 0;
      scheduleReconnect();
    };
  }

  function connect(): void {
    if (activeSocket !== null && (status === 'connecting' || status === 'connected')) {
      return;
    }
    manualDisconnect = false;
    openSocket();
  }

  function disconnect(): void {
    manualDisconnect = true;
    consecutivePreOpen1006 = 0;
    clearRetryTimer();
    attempt = 0;
    generation += 1;
    detachAndCloseActiveSocket(WsCloseCode.NORMAL, 'Client disconnected');
    setStatus('disconnected');
    rejectWaiters('WebSocket disconnected.');
  }

  function reconnectNow(): void {
    if (manualDisconnect || status === 'superseded' || status === 'connected') {
      return;
    }
    clearRetryTimer();
    openSocket();
  }

  function ensureConnected(timeoutMs = DEFAULT_ENSURE_TIMEOUT_MS): Promise<void> {
    if (status === 'connected') {
      return Promise.resolve();
    }
    if (status === 'superseded') {
      return Promise.reject(new Error('WebSocket session was superseded by another device.'));
    }

    return new Promise<void>((resolve, reject) => {
      const waiter: ConnectionWaiter = {
        resolve,
        reject,
        timerId: setTimeoutFn(() => {
          waiters = waiters.filter((item) => item !== waiter);
          reject(new Error('Timed out waiting for WebSocket connection.'));
        }, timeoutMs),
      };
      waiters.push(waiter);

      if (status === 'disconnected') {
        connect();
      } else if (status === 'reconnecting' && activeSocket === null) {
        // Wake immediately from backoff sleep instead of risking ensureConnected() timing out.
        reconnectNow();
      }
    });
  }

  function getStatus(): WsConnectionStatus {
    return status;
  }

  return {
    connect,
    disconnect,
    reconnectNow,
    ensureConnected,
    getStatus,
  };
}
