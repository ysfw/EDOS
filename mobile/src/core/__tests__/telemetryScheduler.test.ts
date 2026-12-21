/// <reference types="jest" />

import {
  createTelemetryScheduler,
  TelemetryTickResult,
} from '../telemetry/telemetryScheduler';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('telemetryScheduler', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs first tick immediately on start() and schedules 2500ms AFTER a slow 4000ms upload settles without overlap', async () => {
    const deferreds: Array<Deferred<TelemetryTickResult>> = [];
    const sendTick = jest.fn(() => {
      const d = createDeferred<TelemetryTickResult>();
      deferreds.push(d);
      return d.promise;
    });

    const scheduler = createTelemetryScheduler({
      intervalMs: 2500,
      sendTick,
    });

    scheduler.start();
    expect(sendTick).toHaveBeenCalledTimes(1);
    expect(scheduler.getStatus().running).toBe(true);
    expect(scheduler.getStatus().inFlight).toBe(true);

    // Advancing 4000ms while the first upload is still pending must NEVER trigger an overlapping tick.
    jest.advanceTimersByTime(4000);
    expect(sendTick).toHaveBeenCalledTimes(1);

    deferreds[0].resolve({
      lat: 31.2156,
      lon: 29.9553,
      sentAt: '2026-12-20T10:00:04Z',
    });
    await flushMicrotasks();

    expect(scheduler.getStatus().inFlight).toBe(false);
    expect(scheduler.getStatus().lastSentAt).toBe('2026-12-20T10:00:04Z');
    expect(scheduler.getStatus().lastCoords).toEqual({ lat: 31.2156, lon: 29.9553 });

    // Next tick must fire exactly 2500ms after settlement.
    jest.advanceTimersByTime(2499);
    expect(sendTick).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(sendTick).toHaveBeenCalledTimes(2);
  });

  it('stop() cancels pending timers and ignores late resolution or rejection of an in-flight tick', async () => {
    const first = createDeferred<TelemetryTickResult>();
    const second = createDeferred<TelemetryTickResult>();
    const sendTick = jest
      .fn<Promise<TelemetryTickResult>, []>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const scheduler = createTelemetryScheduler({
      intervalMs: 2500,
      sendTick,
    });

    scheduler.start();
    expect(sendTick).toHaveBeenCalledTimes(1);

    scheduler.stop();
    expect(scheduler.getStatus().running).toBe(false);
    expect(scheduler.getStatus().inFlight).toBe(false);

    // Late resolution after stop() must not update lastSentAt or schedule another tick.
    first.resolve({ lat: 31.2, lon: 29.9, sentAt: '2026-12-20T10:00:01Z' });
    await flushMicrotasks();

    expect(scheduler.getStatus().lastSentAt).toBeNull();
    jest.advanceTimersByTime(10000);
    expect(sendTick).toHaveBeenCalledTimes(1);

    // Start again, stop while in flight, and verify late rejection does not record an error.
    scheduler.start();
    expect(sendTick).toHaveBeenCalledTimes(2);
    scheduler.stop();

    second.reject(new Error('Network down'));
    await flushMicrotasks();

    expect(scheduler.getStatus().consecutiveFailures).toBe(0);
    expect(scheduler.getStatus().lastError).toBeNull();
    jest.advanceTimersByTime(10000);
    expect(sendTick).toHaveBeenCalledTimes(2);
  });

  it('pause() halts ticks and invalidates in-flight responses; resume() restarts immediately', async () => {
    const first = createDeferred<TelemetryTickResult>();
    const second = createDeferred<TelemetryTickResult>();
    const sendTick = jest
      .fn<Promise<TelemetryTickResult>, []>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const scheduler = createTelemetryScheduler({
      intervalMs: 2500,
      sendTick,
    });

    scheduler.start();
    expect(sendTick).toHaveBeenCalledTimes(1);

    scheduler.pause();
    expect(scheduler.getStatus().running).toBe(true);
    expect(scheduler.getStatus().paused).toBe(true);
    expect(scheduler.getStatus().inFlight).toBe(false);

    first.resolve({ lat: 31.2, lon: 29.9, sentAt: '2026-12-20T10:00:01Z' });
    await flushMicrotasks();
    expect(scheduler.getStatus().lastSentAt).toBeNull();

    jest.advanceTimersByTime(10000);
    expect(sendTick).toHaveBeenCalledTimes(1);

    scheduler.resume();
    expect(scheduler.getStatus().paused).toBe(false);
    expect(sendTick).toHaveBeenCalledTimes(2);

    second.resolve({ lat: 31.21, lon: 29.95, sentAt: '2026-12-20T10:00:11Z' });
    await flushMicrotasks();
    expect(scheduler.getStatus().lastSentAt).toBe('2026-12-20T10:00:11Z');
  });

  it('increments consecutiveFailures on rejection, keeps scheduling, and resets to 0 on next success', async () => {
    const sendTick = jest
      .fn<Promise<TelemetryTickResult>, []>()
      .mockRejectedValueOnce(new Error('Request timed out'))
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce({ lat: 31.22, lon: 29.96, sentAt: '2026-12-20T10:00:10Z' });

    const scheduler = createTelemetryScheduler({
      intervalMs: 2500,
      sendTick,
    });

    scheduler.start();
    await flushMicrotasks();
    expect(scheduler.getStatus().consecutiveFailures).toBe(1);
    expect(scheduler.getStatus().lastError).toBe('Request timed out');

    jest.advanceTimersByTime(2500);
    await flushMicrotasks();
    expect(scheduler.getStatus().consecutiveFailures).toBe(2);
    expect(scheduler.getStatus().lastError).toBe('Network offline');

    jest.advanceTimersByTime(2500);
    await flushMicrotasks();
    expect(scheduler.getStatus().consecutiveFailures).toBe(0);
    expect(scheduler.getStatus().lastError).toBeNull();
    expect(scheduler.getStatus().lastSentAt).toBe('2026-12-20T10:00:10Z');
  });

  it('triggerImmediate() fires immediately when idle between ticks and no-ops when inFlight or paused', async () => {
    const first = createDeferred<TelemetryTickResult>();
    const second = createDeferred<TelemetryTickResult>();
    const sendTick = jest
      .fn<Promise<TelemetryTickResult>, []>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const scheduler = createTelemetryScheduler({
      intervalMs: 2500,
      sendTick,
    });

    scheduler.start();
    expect(sendTick).toHaveBeenCalledTimes(1);

    // No-op while tick #1 is in flight.
    scheduler.triggerImmediate();
    expect(sendTick).toHaveBeenCalledTimes(1);

    first.resolve({ lat: 31.2, lon: 29.9, sentAt: '2026-12-20T10:00:00Z' });
    await flushMicrotasks();

    // Now idle waiting for the 2500ms timer: triggerImmediate() cancels timer and fires tick #2 immediately.
    scheduler.triggerImmediate();
    expect(sendTick).toHaveBeenCalledTimes(2);

    second.resolve({ lat: 31.21, lon: 29.91, sentAt: '2026-12-20T10:00:01Z' });
    await flushMicrotasks();

    // No-op while paused.
    scheduler.pause();
    scheduler.triggerImmediate();
    expect(sendTick).toHaveBeenCalledTimes(2);
  });
});
