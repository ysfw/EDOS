import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient, createApiClient } from '../api/apiClient';
import { ApiError, LoginPayload, OperatorDutyStatus, SignupPayload } from '../api/types';
import {
  deriveWsUrl,
  getDefaultServerBaseUrl,
  loadServerBaseUrl,
  normalizeBaseUrl,
  resetServerBaseUrl as resetStoredServerBaseUrl,
  saveServerBaseUrl,
} from '../config/serverConfig';
import {
  AuthSession,
  clearSession,
  isJwtExpired,
  isMobileRole,
  loadSession,
  saveSession,
} from './sessionStorage';

export type BootState = 'bootstrapping' | 'recovery' | 'unauthenticated' | 'authenticated';

const ADMIN_REJECTED_MESSAGE = 'Admin accounts must use the web dashboard.';
const SESSION_EXPIRED_MESSAGE = 'Session expired. Please sign in again.';
const OPERATOR_MISSING_MESSAGE = 'Operator account not found on this server. Please sign in again.';
const ON_MISSION_SIGNOUT_MESSAGE = 'Resolve your active mission before signing out.';
const RACE_ASSIGNED_SIGNOUT_MESSAGE = 'A mission was just assigned. Resolve it before signing out.';

export interface AuthContextValue {
  bootState: BootState;
  session: AuthSession | null;
  operatorDutyStatus: OperatorDutyStatus | null;
  serverBaseUrl: string;
  wsUrl: string;
  apiClient: ApiClient;
  authNotice: string | null;
  login: (payload: LoginPayload) => Promise<void>;
  signup: (payload: SignupPayload) => Promise<void>;
  logout: () => Promise<void>;
  forceLocalSignOut: () => Promise<void>;
  invalidateSession: (notice: string) => Promise<void>;
  retryBootstrap: () => Promise<void>;
  updateServerBaseUrl: (rawUrl: string) => Promise<string>;
  resetServerBaseUrl: () => Promise<string>;
  setOperatorDutyStatus: (status: OperatorDutyStatus | null) => void;
  clearAuthNotice: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const initialBaseUrl = useMemo(() => getDefaultServerBaseUrl(), []);
  const [bootState, setBootState] = useState<BootState>('bootstrapping');
  const [session, setSession] = useState<AuthSession | null>(null);
  const [operatorDutyStatus, setOperatorDutyStatus] = useState<OperatorDutyStatus | null>(null);
  const [serverBaseUrl, setServerBaseUrl] = useState<string>(initialBaseUrl);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const baseUrlRef = useRef<string>(initialBaseUrl);
  const tokenRef = useRef<string | null>(null);
  const sessionRef = useRef<AuthSession | null>(null);
  const dutyStatusRef = useRef<OperatorDutyStatus | null>(null);
  const suppressGlobalUnauthorizedRef = useRef<boolean>(false);
  const bootRunIdRef = useRef<number>(0);

  const applySessionState = useCallback((next: AuthSession | null) => {
    sessionRef.current = next;
    tokenRef.current = next?.token ?? null;
    setSession(next);
  }, []);

  const applyDutyStatus = useCallback((next: OperatorDutyStatus | null) => {
    dutyStatusRef.current = next;
    setOperatorDutyStatus(next);
  }, []);

  const handleGlobalUnauthorized = useCallback(() => {
    if (suppressGlobalUnauthorizedRef.current) {
      return;
    }
    void clearSession().catch(() => undefined);
    applySessionState(null);
    applyDutyStatus(null);
    setAuthNotice(SESSION_EXPIRED_MESSAGE);
    setBootState('unauthenticated');
  }, [applyDutyStatus, applySessionState]);

  const apiClient = useMemo(
    () =>
      createApiClient({
        getBaseUrl: () => baseUrlRef.current,
        getToken: () => tokenRef.current,
        onUnauthorized: handleGlobalUnauthorized,
      }),
    [handleGlobalUnauthorized],
  );

  const runBootstrap = useCallback(async () => {
    const runId = ++bootRunIdRef.current;
    setBootState('bootstrapping');

    const loadedBaseUrl = await loadServerBaseUrl();
    if (bootRunIdRef.current !== runId) return;
    baseUrlRef.current = loadedBaseUrl;
    setServerBaseUrl(loadedBaseUrl);

    const stored = await loadSession();
    if (bootRunIdRef.current !== runId) return;

    if (!stored) {
      applySessionState(null);
      applyDutyStatus(null);
      setBootState('unauthenticated');
      return;
    }

    if (isJwtExpired(stored.token)) {
      await clearSession().catch(() => undefined);
      if (bootRunIdRef.current !== runId) return;
      applySessionState(null);
      applyDutyStatus(null);
      setAuthNotice(SESSION_EXPIRED_MESSAGE);
      setBootState('unauthenticated');
      return;
    }

    applySessionState(stored);
    suppressGlobalUnauthorizedRef.current = true;
    try {
      if (stored.role === 'OPERATOR') {
        const duty = await apiClient.getOperatorDuty();
        if (bootRunIdRef.current !== runId) return;
        applyDutyStatus(duty.dutyStatus);
        setAuthNotice(null);
        setBootState('authenticated');
      } else {
        await apiClient.getMyIncidents();
        if (bootRunIdRef.current !== runId) return;
        applyDutyStatus(null);
        setAuthNotice(null);
        setBootState('authenticated');
      }
    } catch (error) {
      if (bootRunIdRef.current !== runId) return;
      if (
        error instanceof ApiError &&
        error.kind === 'HTTP' &&
        (error.status === 401 || (stored.role === 'OPERATOR' && error.status === 404))
      ) {
        await clearSession().catch(() => undefined);
        if (bootRunIdRef.current !== runId) return;
        applySessionState(null);
        applyDutyStatus(null);
        setAuthNotice(error.status === 404 ? OPERATOR_MISSING_MESSAGE : SESSION_EXPIRED_MESSAGE);
        setBootState('unauthenticated');
        return;
      }
      // Keep the stored session intact on connectivity/server errors so the user can retry or update server settings.
      setBootState('recovery');
    } finally {
      suppressGlobalUnauthorizedRef.current = false;
    }
  }, [apiClient, applyDutyStatus, applySessionState]);

  useEffect(() => {
    void runBootstrap();
  }, [runBootstrap]);

  const login = useCallback(
    async (payload: LoginPayload) => {
      const res = await apiClient.login(payload);
      if (!isMobileRole(res.role)) {
        await clearSession().catch(() => undefined);
        applySessionState(null);
        applyDutyStatus(null);
        setAuthNotice(ADMIN_REJECTED_MESSAGE);
        throw new Error(ADMIN_REJECTED_MESSAGE);
      }

      const nextSession: AuthSession = {
        token: res.token,
        userId: res.userId,
        fullName: res.fullName,
        email: res.email,
        role: res.role,
      };

      if (nextSession.role === 'OPERATOR') {
        tokenRef.current = nextSession.token;
        suppressGlobalUnauthorizedRef.current = true;
        let dutyStatus: OperatorDutyStatus = 'OFF_DUTY';
        try {
          const duty = await apiClient.getOperatorDuty();
          dutyStatus = duty.dutyStatus;
        } catch (error) {
          if (error instanceof ApiError && error.kind === 'HTTP' && (error.status === 401 || error.status === 404)) {
            tokenRef.current = null;
            throw new Error(OPERATOR_MISSING_MESSAGE);
          }
        } finally {
          suppressGlobalUnauthorizedRef.current = false;
        }
        await saveSession(nextSession);
        applySessionState(nextSession);
        applyDutyStatus(dutyStatus);
      } else {
        await saveSession(nextSession);
        applySessionState(nextSession);
        applyDutyStatus(null);
      }

      setAuthNotice(null);
      setBootState('authenticated');
    },
    [apiClient, applyDutyStatus, applySessionState],
  );

  const signup = useCallback(
    async (payload: SignupPayload) => {
      const res = await apiClient.signup(payload);
      if (!isMobileRole(res.role)) {
        await clearSession().catch(() => undefined);
        applySessionState(null);
        applyDutyStatus(null);
        setAuthNotice(ADMIN_REJECTED_MESSAGE);
        throw new Error(ADMIN_REJECTED_MESSAGE);
      }

      const nextSession: AuthSession = {
        token: res.token,
        userId: res.userId,
        fullName: res.fullName,
        email: res.email,
        role: res.role,
      };
      await saveSession(nextSession);
      applySessionState(nextSession);
      applyDutyStatus(nextSession.role === 'OPERATOR' ? 'OFF_DUTY' : null);
      setAuthNotice(null);
      setBootState('authenticated');
    },
    [apiClient, applyDutyStatus, applySessionState],
  );

  const logout = useCallback(async () => {
    const active = sessionRef.current;
    if (!active) {
      await clearSession().catch(() => undefined);
      applySessionState(null);
      applyDutyStatus(null);
      setBootState('unauthenticated');
      return;
    }

    if (active.role === 'OPERATOR') {
      if (dutyStatusRef.current === 'ON_MISSION') {
        throw new Error(ON_MISSION_SIGNOUT_MESSAGE);
      }
      suppressGlobalUnauthorizedRef.current = true;
      try {
        await apiClient.goOffDuty();
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'HTTP') {
          if (error.status === 401) {
            await clearSession().catch(() => undefined);
            applySessionState(null);
            applyDutyStatus(null);
            setAuthNotice(null);
            setBootState('unauthenticated');
            return;
          }
          if (error.status === 409) {
            applyDutyStatus('ON_MISSION');
            throw new Error(RACE_ASSIGNED_SIGNOUT_MESSAGE);
          }
        }
        const message =
          error instanceof Error ? error.message : 'Unable to go off duty. Check your connection and try again.';
        throw new Error(message);
      } finally {
        suppressGlobalUnauthorizedRef.current = false;
      }
    }

    await clearSession();
    applySessionState(null);
    applyDutyStatus(null);
    setAuthNotice(null);
    setBootState('unauthenticated');
  }, [apiClient, applyDutyStatus, applySessionState]);

  const forceLocalSignOut = useCallback(async () => {
    await clearSession().catch(() => undefined);
    applySessionState(null);
    applyDutyStatus(null);
    setAuthNotice(null);
    setBootState('unauthenticated');
  }, [applyDutyStatus, applySessionState]);

  const invalidateSession = useCallback(
    async (notice: string) => {
      // Null in-memory credentials before awaiting SecureStore deletion and never call /duty/off so a superseded device cannot alter another active device's duty state.
      applySessionState(null);
      applyDutyStatus(null);
      setAuthNotice(notice);
      setBootState('unauthenticated');
      await clearSession().catch(() => undefined);
    },
    [applyDutyStatus, applySessionState],
  );

  const updateServerBaseUrl = useCallback(
    async (rawUrl: string): Promise<string> => {
      const normalized = normalizeBaseUrl(rawUrl);
      await apiClient.checkHealth(normalized);
      await saveServerBaseUrl(normalized);

      const urlChanged = normalized !== baseUrlRef.current;
      baseUrlRef.current = normalized;
      setServerBaseUrl(normalized);

      if (urlChanged && sessionRef.current !== null) {
        await clearSession().catch(() => undefined);
        applySessionState(null);
        applyDutyStatus(null);
        setAuthNotice('Server changed. Please sign in again.');
        setBootState('unauthenticated');
      }
      return normalized;
    },
    [apiClient, applyDutyStatus, applySessionState],
  );

  const resetServerBaseUrl = useCallback(async (): Promise<string> => {
    const defaultUrl = await resetStoredServerBaseUrl();
    const urlChanged = defaultUrl !== baseUrlRef.current;
    baseUrlRef.current = defaultUrl;
    setServerBaseUrl(defaultUrl);

    if (urlChanged && sessionRef.current !== null) {
      await clearSession().catch(() => undefined);
      applySessionState(null);
      applyDutyStatus(null);
      setAuthNotice('Server reset to default. Please sign in again.');
      setBootState('unauthenticated');
    }
    return defaultUrl;
  }, [applyDutyStatus, applySessionState]);

  const clearAuthNotice = useCallback(() => {
    setAuthNotice(null);
  }, []);

  const wsUrl = useMemo(() => deriveWsUrl(serverBaseUrl), [serverBaseUrl]);

  const value = useMemo<AuthContextValue>(
    () => ({
      bootState,
      session,
      operatorDutyStatus,
      serverBaseUrl,
      wsUrl,
      apiClient,
      authNotice,
      login,
      signup,
      logout,
      forceLocalSignOut,
      invalidateSession,
      retryBootstrap: runBootstrap,
      updateServerBaseUrl,
      resetServerBaseUrl,
      setOperatorDutyStatus: applyDutyStatus,
      clearAuthNotice,
    }),
    [
      apiClient,
      applyDutyStatus,
      authNotice,
      bootState,
      clearAuthNotice,
      forceLocalSignOut,
      invalidateSession,
      login,
      logout,
      operatorDutyStatus,
      resetServerBaseUrl,
      runBootstrap,
      serverBaseUrl,
      session,
      signup,
      updateServerBaseUrl,
      wsUrl,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
}
