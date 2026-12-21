import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useAuth } from '../auth/AuthContext';
import { useRealtime } from '../realtime/RealtimeContext';
import { acquireForegroundLocation, LocationFix } from './locationProvider';
import {
  createInitialTelemetryStatus,
  createTelemetryScheduler,
  TelemetryCoords,
  TelemetryScheduler,
  TelemetryStatus,
} from './telemetryScheduler';

const KEEP_AWAKE_TAG = 'edos-operator-duty';
const DEFAULT_MANUAL_COORDS: TelemetryCoords = { lat: 31.2156, lon: 29.9553 };
const TELEMETRY_INTERVAL_MS = 2500;
const GPS_FIX_TIMEOUT_MS = 8000;

export type LocationMode = 'gps' | 'manual';

export interface TelemetryContextValue {
  telemetryStatus: TelemetryStatus;
  keepAwakeActive: boolean;
  locationMode: LocationMode;
  manualCoords: TelemetryCoords;
  setLocationMode: (mode: LocationMode) => void;
  setManualCoords: (lat: number, lon: number) => void;
  resolveCurrentLocation: () => Promise<LocationFix>;
  pauseTelemetry: () => void;
  resumeTelemetry: () => void;
}

const TelemetryContext = createContext<TelemetryContextValue | null>(null);

export function TelemetryProvider({ children }: { children: React.ReactNode }) {
  const { bootState, session, apiClient } = useAuth();
  const { operatorState, dispatchOperator } = useRealtime();

  const [telemetryStatus, setTelemetryStatus] = useState<TelemetryStatus>(() =>
    createInitialTelemetryStatus(),
  );
  const [keepAwakeActive, setKeepAwakeActive] = useState(false);
  const [locationMode, setLocationModeState] = useState<LocationMode>('gps');
  const [manualCoords, setManualCoordsState] = useState<TelemetryCoords>(DEFAULT_MANUAL_COORDS);

  const isTelemetryActive =
    bootState === 'authenticated' &&
    session?.role === 'OPERATOR' &&
    (operatorState.dutyStatus === 'AVAILABLE' || operatorState.dutyStatus === 'ON_MISSION');

  const activeToken = session?.token ?? null;

  const mountedRef = useRef(true);
  const activeRef = useRef(isTelemetryActive);
  const sessionTokenRef = useRef<string | null>(activeToken);
  const apiClientRef = useRef(apiClient);
  const dispatchOperatorRef = useRef(dispatchOperator);
  const locationModeRef = useRef<LocationMode>(locationMode);
  const manualCoordsRef = useRef<TelemetryCoords>(manualCoords);
  const keepAwakeGenRef = useRef(0);

  activeRef.current = isTelemetryActive;
  sessionTokenRef.current = activeToken;
  apiClientRef.current = apiClient;
  dispatchOperatorRef.current = dispatchOperator;

  const resolveCurrentLocation = useCallback(async (): Promise<LocationFix> => {
    if (locationModeRef.current === 'manual') {
      const current = manualCoordsRef.current;
      return {
        lat: current.lat,
        lon: current.lon,
        accuracyM: 0,
        capturedAt: new Date().toISOString(),
      };
    }
    return acquireForegroundLocation(GPS_FIX_TIMEOUT_MS);
  }, []);

  const resolveLocationRef = useRef(resolveCurrentLocation);
  resolveLocationRef.current = resolveCurrentLocation;

  const scheduler = useMemo<TelemetryScheduler>(
    () =>
      createTelemetryScheduler({
        intervalMs: TELEMETRY_INTERVAL_MS,
        sendTick: async () => {
          const expectedToken = sessionTokenRef.current;
          if (!expectedToken || !activeRef.current) {
            throw new Error('Operator telemetry is inactive.');
          }
          const fix = await resolveLocationRef.current();
          if (!mountedRef.current || !activeRef.current || sessionTokenRef.current !== expectedToken) {
            throw new Error('Operator telemetry stopped before upload.');
          }
          const duty = await apiClientRef.current.updateOperatorLocation({
            lat: fix.lat,
            lon: fix.lon,
          });
          if (mountedRef.current && activeRef.current && sessionTokenRef.current === expectedToken) {
            dispatchOperatorRef.current({ type: 'location_updated', duty });
          }
          return {
            lat: duty.lat ?? fix.lat,
            lon: duty.lon ?? fix.lon,
            sentAt: duty.updatedAt ?? new Date().toISOString(),
          };
        },
        onStatusChange: (nextStatus) => {
          if (mountedRef.current) {
            setTelemetryStatus(nextStatus);
          }
        },
      }),
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      keepAwakeGenRef.current += 1;
      scheduler.stop();
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
    };
  }, [scheduler]);

  useEffect(() => {
    const gen = ++keepAwakeGenRef.current;

    if (!isTelemetryActive || !activeToken) {
      scheduler.stop();
      setKeepAwakeActive(false);
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
      return;
    }

    scheduler.start();
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG)
      .then(() => {
        if (!mountedRef.current || keepAwakeGenRef.current !== gen) {
          void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
          return;
        }
        setKeepAwakeActive(true);
      })
      .catch(() => {
        if (mountedRef.current && keepAwakeGenRef.current === gen) {
          setKeepAwakeActive(false);
        }
      });

    return () => {
      if (keepAwakeGenRef.current === gen) {
        keepAwakeGenRef.current += 1;
      }
      scheduler.stop();
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
    };
  }, [activeToken, isTelemetryActive, scheduler]);

  const setLocationMode = useCallback((mode: LocationMode) => {
    locationModeRef.current = mode;
    setLocationModeState(mode);
  }, []);

  const setManualCoords = useCallback(
    (lat: number, lon: number) => {
      const next = { lat, lon };
      // Update ref synchronously so an immediate manual ping sends the new coordinates right away.
      manualCoordsRef.current = next;
      setManualCoordsState(next);
      if (locationModeRef.current === 'manual' && activeRef.current) {
        scheduler.triggerImmediate();
      }
    },
    [scheduler],
  );

  const pauseTelemetry = useCallback(() => {
    scheduler.pause();
  }, [scheduler]);

  const resumeTelemetry = useCallback(() => {
    scheduler.resume();
  }, [scheduler]);

  const value = useMemo<TelemetryContextValue>(
    () => ({
      telemetryStatus,
      keepAwakeActive,
      locationMode,
      manualCoords,
      setLocationMode,
      setManualCoords,
      resolveCurrentLocation,
      pauseTelemetry,
      resumeTelemetry,
    }),
    [
      keepAwakeActive,
      locationMode,
      manualCoords,
      pauseTelemetry,
      resolveCurrentLocation,
      resumeTelemetry,
      setLocationMode,
      setManualCoords,
      telemetryStatus,
    ],
  );

  return <TelemetryContext.Provider value={value}>{children}</TelemetryContext.Provider>;
}

export function useTelemetry(): TelemetryContextValue {
  const ctx = useContext(TelemetryContext);
  if (!ctx) {
    throw new Error('useTelemetry must be used within a TelemetryProvider.');
  }
  return ctx;
}
