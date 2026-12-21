const DEFAULT_INTERVAL_MS = 2500;

export type TelemetryTimerHandle = ReturnType<typeof setTimeout>;

export interface TelemetryCoords {
  lat: number;
  lon: number;
}

export interface TelemetryTickResult {
  lat: number;
  lon: number;
  sentAt: string;
}

export interface TelemetryStatus {
  running: boolean;
  paused: boolean;
  inFlight: boolean;
  lastSentAt: string | null;
  lastCoords: TelemetryCoords | null;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface TelemetrySchedulerOptions {
  intervalMs?: number;
  sendTick: () => Promise<TelemetryTickResult>;
  onStatusChange?: (status: TelemetryStatus) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => TelemetryTimerHandle;
  clearTimeoutFn?: (id: TelemetryTimerHandle) => void;
}

export interface TelemetryScheduler {
  start: () => void;
  stop: () => void;
  pause: () => void;
  resume: () => void;
  triggerImmediate: () => void;
  getStatus: () => TelemetryStatus;
}

export function createInitialTelemetryStatus(): TelemetryStatus {
  return {
    running: false,
    paused: false,
    inFlight: false,
    lastSentAt: null,
    lastCoords: null,
    consecutiveFailures: 0,
    lastError: null,
  };
}

function cloneStatus(status: TelemetryStatus): TelemetryStatus {
  return {
    ...status,
    lastCoords: status.lastCoords ? { ...status.lastCoords } : null,
  };
}

export function createTelemetryScheduler(
  options: TelemetrySchedulerOptions,
): TelemetryScheduler {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const setTimeoutFn =
    options.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id: TelemetryTimerHandle) => clearTimeout(id));

  let status: TelemetryStatus = createInitialTelemetryStatus();
  let runId = 0;
  let timerId: TelemetryTimerHandle | null = null;

  function clearPendingTimer(): void {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function emit(): void {
    options.onStatusChange?.(cloneStatus(status));
  }

  function scheduleNext(gen: number): void {
    clearPendingTimer();
    if (gen !== runId || !status.running || status.paused) {
      return;
    }
    timerId = setTimeoutFn(() => {
      timerId = null;
      if (gen !== runId || !status.running || status.paused) {
        return;
      }
      void executeTick(gen);
    }, intervalMs);
  }

  async function executeTick(gen: number): Promise<void> {
    if (gen !== runId || !status.running || status.paused || status.inFlight) {
      return;
    }

    clearPendingTimer();
    status = { ...status, inFlight: true };
    emit();

    try {
      const result = await options.sendTick();
      // Drop late completions if stop() or pause() incremented runId while sendTick() was in flight.
      if (gen !== runId) {
        return;
      }
      status = {
        ...status,
        inFlight: false,
        lastSentAt: result.sentAt,
        lastCoords: { lat: result.lat, lon: result.lon },
        consecutiveFailures: 0,
        lastError: null,
      };
      emit();
      scheduleNext(gen);
    } catch (error) {
      if (gen !== runId) {
        return;
      }
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : 'Unable to send GPS location update.';
      status = {
        ...status,
        inFlight: false,
        consecutiveFailures: status.consecutiveFailures + 1,
        lastError: message,
      };
      emit();
      scheduleNext(gen);
    }
  }

  function start(): void {
    if (status.running && !status.paused) {
      return;
    }
    clearPendingTimer();
    runId += 1;
    const gen = runId;
    status = {
      ...status,
      running: true,
      paused: false,
      inFlight: false,
    };
    emit();
    void executeTick(gen);
  }

  function pause(): void {
    if (!status.running || status.paused) {
      return;
    }
    clearPendingTimer();
    runId += 1;
    status = {
      ...status,
      paused: true,
      inFlight: false,
    };
    emit();
  }

  function resume(): void {
    if (!status.running || !status.paused) {
      return;
    }
    clearPendingTimer();
    runId += 1;
    const gen = runId;
    status = {
      ...status,
      paused: false,
      inFlight: false,
    };
    emit();
    void executeTick(gen);
  }

  function stop(): void {
    clearPendingTimer();
    runId += 1;
    const wasActive =
      status.running ||
      status.paused ||
      status.inFlight ||
      status.consecutiveFailures > 0 ||
      status.lastError !== null;
    status = {
      ...status,
      running: false,
      paused: false,
      inFlight: false,
      consecutiveFailures: 0,
      lastError: null,
    };
    if (wasActive) {
      emit();
    }
  }

  function triggerImmediate(): void {
    if (!status.running || status.paused || status.inFlight) {
      return;
    }
    clearPendingTimer();
    void executeTick(runId);
  }

  function getStatus(): TelemetryStatus {
    return cloneStatus(status);
  }

  return {
    start,
    stop,
    pause,
    resume,
    triggerImmediate,
    getStatus,
  };
}
