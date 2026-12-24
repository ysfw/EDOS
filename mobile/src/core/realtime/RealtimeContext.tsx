import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { isJwtExpired } from '../auth/sessionStorage';
import {
  CitizenAction,
  CitizenIncident,
  citizenReducer,
  CitizenState,
  createInitialCitizenState,
  selectOrderedIncidents,
} from '../state/citizenStore';
import {
  createInitialOperatorState,
  OperatorAction,
  operatorReducer,
  OperatorState,
} from '../state/operatorStore';
import { createWsClient, SessionValidationResult, WsClient } from './wsClient';
import { WsConnectionStatus, WsServerEvent } from './wsTypes';

const SUPERSEDED_NOTICE = 'Your account signed in on another device. Please sign in again.';
const SESSION_EXPIRED_NOTICE = 'Session expired. Please sign in again.';
const ACCOUNT_MISSING_NOTICE = 'Account no longer exists. Please sign in again.';

export interface RealtimeContextValue {
  wsStatus: WsConnectionStatus;
  ensureWsConnected: (timeoutMs?: number) => Promise<void>;
  reconnectWs: () => void;
  syncOperatorState: () => Promise<void>;
  operatorState: OperatorState;
  dispatchOperator: (action: OperatorAction) => void;
  citizenState: CitizenState;
  citizenIncidents: CitizenIncident[];
  dispatchCitizen: (action: CitizenAction) => void;
  syncError: string | null;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const {
    bootState,
    session,
    operatorDutyStatus,
    wsUrl,
    apiClient,
    setOperatorDutyStatus,
    invalidateSession,
  } = useAuth();

  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [syncError, setSyncError] = useState<string | null>(null);

  const [operatorState, setOperatorState] = useState<OperatorState>(() =>
    createInitialOperatorState(operatorDutyStatus ?? 'OFF_DUTY'),
  );
  const [citizenState, setCitizenState] = useState<CitizenState>(() =>
    createInitialCitizenState(),
  );

  const mountedRef = useRef(true);
  const bootStateRef = useRef(bootState);
  const sessionRef = useRef(session);
  const wsUrlRef = useRef(wsUrl);
  const apiClientRef = useRef(apiClient);
  const initialDutyStatusRef = useRef(operatorDutyStatus);
  const setOperatorDutyStatusRef = useRef(setOperatorDutyStatus);
  const invalidateSessionRef = useRef(invalidateSession);
  const operatorStateRef = useRef<OperatorState>(operatorState);
  const citizenStateRef = useRef<CitizenState>(citizenState);
  const operatorSyncInFlightRef = useRef<Promise<void> | null>(null);

  bootStateRef.current = bootState;
  sessionRef.current = session;
  wsUrlRef.current = wsUrl;
  apiClientRef.current = apiClient;
  initialDutyStatusRef.current = operatorDutyStatus;
  setOperatorDutyStatusRef.current = setOperatorDutyStatus;
  invalidateSessionRef.current = invalidateSession;

  const isSessionCurrent = useCallback((expectedToken: string) => {
    return (
      mountedRef.current &&
      bootStateRef.current === 'authenticated' &&
      sessionRef.current?.token === expectedToken
    );
  }, []);

  const dispatchOperator = useCallback((action: OperatorAction): OperatorState => {
    const prev = operatorStateRef.current;
    const next = operatorReducer(prev, action);
    operatorStateRef.current = next;
    setOperatorState(next);

    // Keep AuthContext's duty status synchronized for OperatorShellScreen's ON_MISSION logout guard.
    if (
      action.type !== 'reset' &&
      bootStateRef.current === 'authenticated' &&
      sessionRef.current?.role === 'OPERATOR' &&
      next.dutyStatus !== prev.dutyStatus
    ) {
      setOperatorDutyStatusRef.current(next.dutyStatus);
    }
    return next;
  }, []);

  const dispatchCitizen = useCallback((action: CitizenAction) => {
    const next = citizenReducer(citizenStateRef.current, action);
    citizenStateRef.current = next;
    setCitizenState(next);
  }, []);

  const syncOperatorState = useCallback(async (): Promise<void> => {
    const currentSession = sessionRef.current;
    if (
      !currentSession ||
      bootStateRef.current !== 'authenticated' ||
      currentSession.role !== 'OPERATOR'
    ) {
      return;
    }
    if (operatorSyncInFlightRef.current) {
      return operatorSyncInFlightRef.current;
    }

    const expectedToken = currentSession.token;
    const client = apiClientRef.current;

    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        const missionIdBeforeFetch = operatorStateRef.current.activeMission?.assignmentId ?? null;
        const duty = await client.getOperatorDuty();
        if (!isSessionCurrent(expectedToken)) return;

        dispatchOperator({
          type: 'duty_loaded',
          duty,
          missionIdAtRequestStart: missionIdBeforeFetch,
        });
        setSyncError(null);

        if (duty.dutyStatus === 'ON_MISSION') {
          try {
            const assignment = await client.getActiveAssignment();
            if (!isSessionCurrent(expectedToken)) return;
            const afterFallback = dispatchOperator({ type: 'assignment_fallback_loaded', assignment });

            const currentMission = afterFallback.activeMission;
            const missingMetadata =
              currentMission !== null &&
              currentMission.assignmentId === assignment.assignmentId &&
              (currentMission.lat === null ||
                currentMission.lon === null ||
                currentMission.severity === null ||
                currentMission.description === null);

            if (missingMetadata) {
              try {
                const incident = await client.getIncident(assignment.incidentId);
                if (!isSessionCurrent(expectedToken)) return;
                dispatchOperator({
                  type: 'assignment_fallback_loaded',
                  assignment,
                  incident,
                });
              } catch (incidentError) {
                if (!isSessionCurrent(expectedToken)) return;
                if (
                  incidentError instanceof ApiError &&
                  incidentError.kind === 'HTTP' &&
                  incidentError.status === 401
                ) {
                  return;
                }
                setSyncError(
                  incidentError instanceof Error
                    ? incidentError.message
                    : 'Failed to load incident details for active mission.',
                );
              }
            }
          } catch (assignmentError) {
            if (!isSessionCurrent(expectedToken)) return;
            if (assignmentError instanceof ApiError && assignmentError.kind === 'HTTP') {
              if (assignmentError.status === 401) {
                return;
              }
              if (assignmentError.status === 404) {
                // Mission resolved between /duty and /assignments/active; re-fetch /duty once to clear state cleanly.
                const missionIdBeforeRetry =
                  operatorStateRef.current.activeMission?.assignmentId ?? null;
                try {
                  const refreshedDuty = await client.getOperatorDuty();
                  if (!isSessionCurrent(expectedToken)) return;
                  dispatchOperator({
                    type: 'duty_loaded',
                    duty: refreshedDuty,
                    missionIdAtRequestStart: missionIdBeforeRetry,
                  });
                  setSyncError(null);
                } catch (retryError) {
                  if (!isSessionCurrent(expectedToken)) return;
                  if (retryError instanceof ApiError && retryError.kind === 'HTTP') {
                    if (retryError.status === 404) {
                      void invalidateSessionRef.current(ACCOUNT_MISSING_NOTICE);
                      return;
                    }
                    if (retryError.status === 401) {
                      return;
                    }
                  }
                }
                return;
              }
            }
            setSyncError(
              assignmentError instanceof Error
                ? assignmentError.message
                : 'Failed to sync active mission.',
            );
          }
        }
      } catch (error) {
        if (!isSessionCurrent(expectedToken)) return;
        if (error instanceof ApiError && error.kind === 'HTTP') {
          if (error.status === 404) {
            void invalidateSessionRef.current(ACCOUNT_MISSING_NOTICE);
            return;
          }
          if (error.status === 401) {
            return;
          }
        }
        setSyncError(error instanceof Error ? error.message : 'Failed to sync operator duty status.');
      } finally {
        if (run !== null && operatorSyncInFlightRef.current === run) {
          operatorSyncInFlightRef.current = null;
        }
      }
    })();

    operatorSyncInFlightRef.current = run;
    return run;
  }, [dispatchOperator, isSessionCurrent]);

  const hydrateAfterConnected = useCallback(async () => {
    const currentSession = sessionRef.current;
    if (!currentSession || bootStateRef.current !== 'authenticated') {
      return;
    }

    if (currentSession.role === 'CITIZEN') {
      const expectedToken = currentSession.token;
      const client = apiClientRef.current;
      try {
        const incidents = await client.getMyIncidents();
        if (!isSessionCurrent(expectedToken)) return;
        dispatchCitizen({ type: 'snapshot_loaded', incidents });
        setSyncError(null);
      } catch (error) {
        if (!isSessionCurrent(expectedToken)) return;
        if (error instanceof ApiError && error.kind === 'HTTP' && error.status === 401) {
          return;
        }
        setSyncError(error instanceof Error ? error.message : 'Failed to sync incident list.');
      }
      return;
    }

    await syncOperatorState();
  }, [dispatchCitizen, isSessionCurrent, syncOperatorState]);

  const handleWsEvent = useCallback(
    (event: Exclude<WsServerEvent, { type: 'ignored' }>) => {
      const currentSession = sessionRef.current;
      if (!currentSession || bootStateRef.current !== 'authenticated') {
        return;
      }

      if (event.type === 'connected') {
        void hydrateAfterConnected();
        return;
      }

      if (event.type === 'assignment_pushed' && currentSession.role === 'OPERATOR') {
        dispatchOperator({ type: 'assignment_pushed', payload: event.data });
        if (operatorStateRef.current.activeMission !== null) {
          setOperatorDutyStatusRef.current('ON_MISSION');
        }
        return;
      }

      if (event.type === 'incident_updated' && currentSession.role === 'CITIZEN') {
        dispatchCitizen({ type: 'incident_updated', payload: event.data });
      }
    },
    [dispatchCitizen, dispatchOperator, hydrateAfterConnected],
  );

  const handleWsEventRef = useRef(handleWsEvent);
  handleWsEventRef.current = handleWsEvent;

  const validateSession = useCallback(async (): Promise<SessionValidationResult> => {
    const currentSession = sessionRef.current;
    if (!currentSession || bootStateRef.current !== 'authenticated') {
      return 'unknown';
    }
    const expectedToken = currentSession.token;
    const client = apiClientRef.current;
    try {
      if (currentSession.role === 'OPERATOR') {
        await client.getOperatorDuty();
      } else {
        await client.getMyIncidents();
      }
      return isSessionCurrent(expectedToken) ? 'valid' : 'unknown';
    } catch (error) {
      if (!isSessionCurrent(expectedToken)) {
        return 'unknown';
      }
      if (error instanceof ApiError && error.kind === 'HTTP') {
        if (
          error.status === 401 ||
          (currentSession.role === 'OPERATOR' && error.status === 404)
        ) {
          return 'invalid';
        }
      }
      return 'unknown';
    }
  }, [isSessionCurrent]);

  const validateSessionRef = useRef(validateSession);
  validateSessionRef.current = validateSession;

  const wsClient = useMemo<WsClient>(
    () =>
      createWsClient({
        getWsUrl: () => wsUrlRef.current,
        getToken: () => sessionRef.current?.token ?? null,
        isTokenExpired: (token) => isJwtExpired(token),
        validateSession: () => validateSessionRef.current(),
        onEvent: (event) => handleWsEventRef.current(event),
        onStatusChange: (nextStatus) => {
          if (mountedRef.current) {
            setWsStatus(nextStatus);
          }
        },
        onSuperseded: () => {
          void invalidateSessionRef.current(SUPERSEDED_NOTICE);
        },
        onAuthInvalid: () => {
          void invalidateSessionRef.current(SESSION_EXPIRED_NOTICE);
        },
      }),
    [],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      wsClient.disconnect();
    };
  }, [wsClient]);

  const activeToken = session?.token ?? null;
  const activeRole = session?.role ?? null;

  useEffect(() => {
    operatorSyncInFlightRef.current = null;
    if (bootState !== 'authenticated' || !activeToken || !activeRole) {
      wsClient.disconnect();
      dispatchOperator({ type: 'reset', initialDutyStatus: 'OFF_DUTY' });
      dispatchCitizen({ type: 'reset' });
      setSyncError(null);
      return;
    }

    setSyncError(null);
    dispatchCitizen({ type: 'reset' });
    dispatchOperator({
      type: 'reset',
      initialDutyStatus: activeRole === 'OPERATOR' ? (initialDutyStatusRef.current ?? 'OFF_DUTY') : 'OFF_DUTY',
    });
    wsClient.connect();

    return () => {
      wsClient.disconnect();
    };
  }, [activeRole, activeToken, bootState, dispatchCitizen, dispatchOperator, wsClient, wsUrl]);

  useEffect(() => {
    if (bootState !== 'authenticated' || !activeToken) {
      return;
    }
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        wsClient.reconnectNow();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [activeToken, bootState, wsClient]);

  const ensureWsConnected = useCallback(
    (timeoutMs?: number) => wsClient.ensureConnected(timeoutMs),
    [wsClient],
  );

  const reconnectWs = useCallback(() => {
    wsClient.reconnectNow();
  }, [wsClient]);

  const citizenIncidents = useMemo(() => selectOrderedIncidents(citizenState), [citizenState]);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      wsStatus,
      ensureWsConnected,
      reconnectWs,
      syncOperatorState,
      operatorState,
      dispatchOperator,
      citizenState,
      citizenIncidents,
      dispatchCitizen,
      syncError,
    }),
    [
      citizenIncidents,
      citizenState,
      dispatchCitizen,
      dispatchOperator,
      ensureWsConnected,
      operatorState,
      reconnectWs,
      syncError,
      syncOperatorState,
      wsStatus,
    ],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const ctx = useContext(RealtimeContext);
  if (!ctx) {
    throw new Error('useRealtime must be used within a RealtimeProvider.');
  }
  return ctx;
}
