import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, OperatorDutyStatus } from '../../core/api/types';
import { useAuth } from '../../core/auth/AuthContext';
import { useRealtime } from '../../core/realtime/RealtimeContext';
import type { OperatorMission } from '../../core/state/operatorStore';
import { useTelemetry } from '../../core/telemetry/TelemetryContext';
import { BrandHeader } from '../../shared/components/BrandHeader';
import { WsStatusPill } from '../../shared/components/WsStatusPill';
import { colors, incidentStatusColors, operatorStatusColors, radii, spacing } from '../../shared/theme';
import { ServerSettingsModal } from '../auth/ServerSettingsModal';
import { ActiveMissionCard } from './ActiveMissionCard';
import { DemoLocationPanel } from './DemoLocationPanel';
import {
  buildResolutionNotice,
  formatCoordPair,
  formatOperatorTimestamp,
  getDutyStatusDisplay,
} from './operatorHelpers';
import { resolveOperatorDisplayCoords } from './operatorMapHelpers';
import { OperatorMissionMap } from './OperatorMissionMap';

type BusyControl = 'duty_on' | 'duty_off' | 'signout' | null;
type BusyMissionAction = 'arrive' | 'resolve' | null;

const CONNECT_TIMEOUT_MS = 8000;
const TELEMETRY_FAILURE_WARN_THRESHOLD = 3;

export function OperatorShellScreen() {
  const { session, operatorDutyStatus, apiClient, logout, forceLocalSignOut } = useAuth();
  const {
    wsStatus,
    ensureWsConnected,
    reconnectWs,
    syncOperatorState,
    operatorState,
    dispatchOperator,
    syncError,
  } = useRealtime();
  const {
    telemetryStatus,
    keepAwakeActive,
    locationMode,
    manualCoords,
    setManualCoords,
    resolveCurrentLocation,
    pauseTelemetry,
    resumeTelemetry,
  } = useTelemetry();

  const [busyControl, setBusyControl] = useState<BusyControl>(null);
  const [busyMissionAction, setBusyMissionAction] = useState<BusyMissionAction>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [showForceLocalSignOut, setShowForceLocalSignOut] = useState(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [missionError, setMissionError] = useState<string | null>(null);
  const [resolutionNotice, setResolutionNotice] = useState<string | null>(null);
  const [retryingSync, setRetryingSync] = useState(false);

  const mountedRef = useRef(true);
  const actionInFlightRef = useRef(false);
  const activeMissionRef = useRef<OperatorMission | null>(operatorState.activeMission);
  activeMissionRef.current = operatorState.activeMission;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeMission = operatorState.activeMission;
  const prevMissionIdRef = useRef<number | null>(activeMission?.assignmentId ?? null);
  useEffect(() => {
    const currentId = activeMission?.assignmentId ?? null;
    setMissionError(null);
    // Clear stale resolution banners when a new mission starts while preserving notices set after returning to AVAILABLE or chaining.
    if (currentId !== null && prevMissionIdRef.current !== currentId) {
      setResolutionNotice(null);
    }
    prevMissionIdRef.current = currentId;
  }, [activeMission?.assignmentId]);

  const dutyStatus: OperatorDutyStatus =
    activeMission !== null
      ? 'ON_MISSION'
      : operatorState.hasSyncedDuty
        ? operatorState.dutyStatus
        : (operatorDutyStatus ?? operatorState.dutyStatus);
  const dutyDisplay = getDutyStatusDisplay(dutyStatus);
  const isOnMission = dutyStatus === 'ON_MISSION' || activeMission !== null;
  const signOutDisabled = isOnMission || busyControl !== null || busyMissionAction !== null;

  const operatorId = session?.userId ?? 0;
  const operatorLabel = session?.fullName ?? 'Operator';
  const operatorCoords = useMemo(
    () =>
      resolveOperatorDisplayCoords({
        telemetryCoords: telemetryStatus.lastCoords,
        storeLat: operatorState.lastKnownLat,
        storeLon: operatorState.lastKnownLon,
        locationMode,
        manualCoords,
      }),
    [
      locationMode,
      manualCoords,
      operatorState.lastKnownLat,
      operatorState.lastKnownLon,
      telemetryStatus.lastCoords,
    ],
  );

  const handleRetrySync = useCallback(async () => {
    setRetryingSync(true);
    try {
      await syncOperatorState();
    } finally {
      if (mountedRef.current) {
        setRetryingSync(false);
      }
    }
  }, [syncOperatorState]);

  const handleSignOut = useCallback(async () => {
    if (actionInFlightRef.current || isOnMission) {
      return;
    }
    actionInFlightRef.current = true;
    setBusyControl('signout');
    setControlError(null);
    setShowForceLocalSignOut(false);
    pauseTelemetry();

    try {
      await logout();
    } catch (error) {
      if (!mountedRef.current) return;
      resumeTelemetry();
      const message = error instanceof Error ? error.message : 'Unable to sign out right now.';
      const lower = message.toLowerCase();
      setControlError(message);
      if (lower.includes('mission')) {
        dispatchOperator({ type: 'duty_off_conflict' });
        void syncOperatorState();
      } else if (
        lower.includes('unable to reach server') ||
        lower.includes('timed out') ||
        lower.includes('network') ||
        lower.includes('connection')
      ) {
        setShowForceLocalSignOut(true);
      }
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyControl(null);
      }
    }
  }, [dispatchOperator, isOnMission, logout, pauseTelemetry, resumeTelemetry, syncOperatorState]);

  const handleForceLocalSignOut = useCallback(() => {
    Alert.alert(
      'Force local sign out?',
      'The server could not be reached, so your duty status will not be updated on the server. Sign out on this device anyway?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out Locally',
          style: 'destructive',
          onPress: () => {
            pauseTelemetry();
            void forceLocalSignOut();
          },
        },
      ],
    );
  }, [forceLocalSignOut, pauseTelemetry]);

  const handleGoOnDuty = useCallback(async () => {
    if (actionInFlightRef.current) {
      return;
    }
    actionInFlightRef.current = true;
    setBusyControl('duty_on');
    setControlError(null);
    setShowForceLocalSignOut(false);
    setResolutionNotice(null);

    try {
      const fix = await resolveCurrentLocation();
      if (!mountedRef.current) return;
      // Connect WebSocket before calling /duty/on so immediate async dispatches are pushed live.
      await ensureWsConnected(CONNECT_TIMEOUT_MS);
      if (!mountedRef.current) return;
      const duty = await apiClient.goOnDuty({ lat: fix.lat, lon: fix.lon });
      if (!mountedRef.current) return;
      dispatchOperator({ type: 'duty_on_succeeded', duty });
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.kind === 'HTTP') {
        if (error.status === 401) {
          return;
        }
        if (error.status === 409) {
          setControlError(error.message);
          void syncOperatorState();
          return;
        }
      }
      setControlError(
        error instanceof Error ? error.message : 'Unable to go on duty. Please try again.',
      );
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyControl(null);
      }
    }
  }, [apiClient, dispatchOperator, ensureWsConnected, resolveCurrentLocation, syncOperatorState]);

  const handleGoOffDuty = useCallback(async () => {
    if (actionInFlightRef.current || isOnMission) {
      return;
    }
    actionInFlightRef.current = true;
    setBusyControl('duty_off');
    setControlError(null);
    setShowForceLocalSignOut(false);
    setResolutionNotice(null);
    pauseTelemetry();

    try {
      const duty = await apiClient.goOffDuty();
      if (!mountedRef.current) return;
      dispatchOperator({ type: 'duty_off_succeeded', duty });
    } catch (error) {
      if (!mountedRef.current) return;
      resumeTelemetry();
      if (error instanceof ApiError && error.kind === 'HTTP') {
        if (error.status === 401) {
          return;
        }
        if (error.status === 409) {
          dispatchOperator({ type: 'duty_off_conflict' });
          setControlError('A mission was just assigned. Resolve it before going off duty.');
          void syncOperatorState();
          return;
        }
      }
      setControlError(
        error instanceof Error ? error.message : 'Unable to go off duty. Please try again.',
      );
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyControl(null);
      }
    }
  }, [apiClient, dispatchOperator, isOnMission, pauseTelemetry, resumeTelemetry, syncOperatorState]);

  const handleMarkArrived = useCallback(async () => {
    const mission = activeMissionRef.current;
    if (!mission || actionInFlightRef.current) {
      return;
    }
    actionInFlightRef.current = true;
    setBusyMissionAction('arrive');
    setMissionError(null);

    try {
      const updated = await apiClient.markArrived(mission.assignmentId);
      if (!mountedRef.current) return;
      dispatchOperator({ type: 'assignment_arrived', payload: updated });
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.kind === 'HTTP') {
        if (error.status === 401) {
          return;
        }
        if (error.status === 409 || error.status === 404 || error.status === 403) {
          setMissionError(error.message);
          void syncOperatorState();
          return;
        }
      }
      setMissionError(
        error instanceof Error ? error.message : 'Unable to mark arrived. Please retry.',
      );
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyMissionAction(null);
      }
    }
  }, [apiClient, dispatchOperator, syncOperatorState]);

  const handleMarkResolved = useCallback(async () => {
    const mission = activeMissionRef.current;
    if (!mission || actionInFlightRef.current) {
      return;
    }
    const resolvingId = mission.assignmentId;
    const resolvingIncidentId = mission.incidentId;

    actionInFlightRef.current = true;
    setBusyMissionAction('resolve');
    setMissionError(null);

    try {
      const resolved = await apiClient.markResolved(resolvingId);
      if (!mountedRef.current) return;
      dispatchOperator({ type: 'assignment_resolved', payload: resolved });

      // If async re-dispatch already pushed a newer assignment over WS before /resolve returned, surface it cleanly.
      const latestMission = activeMissionRef.current;
      const chainedNext =
        latestMission !== null && latestMission.assignmentId !== resolvingId ? latestMission : null;
      setResolutionNotice(buildResolutionNotice(resolvingIncidentId, chainedNext));
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof ApiError && error.kind === 'HTTP') {
        if (error.status === 401) {
          return;
        }
        if (error.status === 409 || error.status === 404 || error.status === 403) {
          setMissionError(error.message);
          void syncOperatorState();
          return;
        }
      }
      setMissionError(
        error instanceof Error ? error.message : 'Unable to resolve mission. Please retry.',
      );
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setBusyMissionAction(null);
      }
    }
  }, [apiClient, dispatchOperator, syncOperatorState]);

  const telemetryStateLabel = telemetryStatus.running
    ? telemetryStatus.paused
      ? 'Paused'
      : 'Active (2.5s)'
    : 'Stopped';

  const dutyCopy =
    dutyStatus === 'ON_MISSION'
      ? 'Active mission in progress. Resolve to go off duty or sign out.'
      : dutyStatus === 'AVAILABLE'
        ? 'Waiting for nearest high-priority dispatch...'
        : 'You are currently off duty. Go on duty to start live GPS streaming and receive assignments.';

  const lastCoordsLat = telemetryStatus.lastCoords?.lat ?? operatorState.lastKnownLat;
  const lastCoordsLon = telemetryStatus.lastCoords?.lon ?? operatorState.lastKnownLon;
  const lastPingIso = telemetryStatus.lastSentAt ?? operatorState.locationUpdatedAt;

  return (
    <SafeAreaView style={styles.safeArea}>
      <BrandHeader
        statusPill={{ label: dutyDisplay.label, color: dutyDisplay.color }}
        subtitle={session?.fullName}
        onSignOut={() => void handleSignOut()}
        signOutDisabled={signOutDisabled}
        signingOut={busyControl === 'signout'}
      />

      <View style={styles.subBar}>
        <View style={styles.subBarLeft}>
          <WsStatusPill status={wsStatus} />
          {keepAwakeActive ? (
            <View style={styles.awakePill}>
              <Text style={styles.awakePillText}>Awake lock on</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.subBarActions}>
          {wsStatus === 'reconnecting' || wsStatus === 'disconnected' ? (
            <Pressable
              accessibilityRole="button"
              onPress={reconnectWs}
              style={({ pressed }) => [
                styles.reconnectButton,
                pressed ? styles.reconnectButtonPressed : null,
              ]}
            >
              <Text style={styles.reconnectButtonText}>Reconnect</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Server Settings"
            onPress={() => setSettingsVisible(true)}
            style={({ pressed }) => [
              styles.serverButton,
              pressed ? styles.reconnectButtonPressed : null,
            ]}
          >
            <Text style={styles.serverButtonText}>Server</Text>
          </Pressable>
        </View>
      </View>

      {syncError ? (
        <View style={styles.syncAlertStrip} accessibilityRole="alert">
          <Text style={styles.syncAlertText}>{syncError}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={retryingSync}
            onPress={() => void handleRetrySync()}
          >
            <Text style={styles.retrySyncLink}>{retryingSync ? 'Syncing...' : 'Retry sync'}</Text>
          </Pressable>
        </View>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {resolutionNotice ? (
            <View style={styles.noticeStrip}>
              <Text style={styles.noticeStripText}>{resolutionNotice}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dismiss notice"
                onPress={() => setResolutionNotice(null)}
              >
                <Text style={styles.dismissLink}>Dismiss</Text>
              </Pressable>
            </View>
          ) : null}

          {activeMission ? (
            <ActiveMissionCard
              mission={activeMission}
              busyAction={busyMissionAction}
              errorMessage={missionError}
              onMarkArrived={() => void handleMarkArrived()}
              onMarkResolved={() => void handleMarkResolved()}
              mapSlot={
                <OperatorMissionMap
                  operatorId={operatorId}
                  operatorLabel={operatorLabel}
                  dutyStatus={dutyStatus}
                  operatorCoords={operatorCoords}
                  activeMission={activeMission}
                  locationMode={locationMode}
                  onManualMove={setManualCoords}
                  height={260}
                />
              }
            />
          ) : null}

          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>Duty & Telemetry</Text>
              <View style={styles.dutyBadge}>
                <View style={[styles.dutyDot, { backgroundColor: dutyDisplay.color }]} />
                <Text style={styles.dutyBadgeText}>{dutyDisplay.label}</Text>
              </View>
            </View>

            <Text style={styles.dutyCopy}>{dutyCopy}</Text>

            {controlError ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{controlError}</Text>
                {showForceLocalSignOut && !isOnMission ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={handleForceLocalSignOut}
                    style={styles.forceSignOutButton}
                  >
                    <Text style={styles.forceSignOutText}>Force local sign out</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {dutyStatus === 'OFF_DUTY' ? (
              <Pressable
                accessibilityRole="button"
                disabled={busyControl !== null}
                onPress={() => void handleGoOnDuty()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && busyControl === null ? styles.primaryButtonPressed : null,
                  busyControl !== null ? styles.buttonDisabled : null,
                ]}
              >
                {busyControl === 'duty_on' ? (
                  <View style={styles.busyRow}>
                    <ActivityIndicator size="small" color={colors.onAccent} />
                    <Text style={styles.primaryButtonText}>Going on duty...</Text>
                  </View>
                ) : (
                  <Text style={styles.primaryButtonText}>Go On Duty</Text>
                )}
              </Pressable>
            ) : dutyStatus === 'AVAILABLE' ? (
              <Pressable
                accessibilityRole="button"
                disabled={busyControl !== null}
                onPress={() => void handleGoOffDuty()}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && busyControl === null ? styles.secondaryButtonPressed : null,
                  busyControl !== null ? styles.buttonDisabled : null,
                ]}
              >
                {busyControl === 'duty_off' ? (
                  <View style={styles.busyRow}>
                    <ActivityIndicator size="small" color={colors.inkSecondary} />
                    <Text style={styles.secondaryButtonText}>Going off duty...</Text>
                  </View>
                ) : (
                  <Text style={styles.secondaryButtonText}>Go Off Duty</Text>
                )}
              </Pressable>
            ) : (
              <View style={styles.onMissionLockBox}>
                <View
                  style={[styles.dutyDot, { backgroundColor: operatorStatusColors.ON_MISSION }]}
                />
                <Text style={styles.onMissionLockText}>
                  Duty off and sign out are locked until the active mission is resolved.
                </Text>
              </View>
            )}

            <View style={styles.telemetrySection}>
              <View style={styles.row}>
                <Text style={styles.rowLabel}>GPS telemetry</Text>
                <Text style={[styles.rowValue, styles.tabular]}>{telemetryStateLabel}</Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.rowLabel}>Last ping</Text>
                <Text style={[styles.rowValue, styles.tabular]}>
                  {formatOperatorTimestamp(lastPingIso)}
                </Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.rowLabel}>Last coordinates</Text>
                <Text style={[styles.rowValue, styles.tabular]}>
                  {formatCoordPair(lastCoordsLat, lastCoordsLon)}
                </Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.rowLabel}>Screen wake lock</Text>
                <Text style={styles.rowValue}>{keepAwakeActive ? 'Active' : 'Inactive'}</Text>
              </View>
            </View>

            {telemetryStatus.consecutiveFailures >= TELEMETRY_FAILURE_WARN_THRESHOLD ? (
              <View style={styles.telemetryWarnBox}>
                <Text style={styles.telemetryWarnText}>
                  GPS upload failing ({telemetryStatus.consecutiveFailures} attempts):{' '}
                  {telemetryStatus.lastError ?? 'Check network or GPS permissions.'}
                </Text>
              </View>
            ) : null}
          </View>

          {!activeMission ? (
            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardTitle}>Live Unit Position</Text>
                <View style={styles.dutyBadge}>
                  <View style={[styles.dutyDot, { backgroundColor: dutyDisplay.color }]} />
                  <Text style={styles.dutyBadgeText}>
                    {locationMode === 'manual' ? 'Manual' : 'GPS'}
                  </Text>
                </View>
              </View>
              <View style={styles.standbyMapFrame}>
                <OperatorMissionMap
                  operatorId={operatorId}
                  operatorLabel={operatorLabel}
                  dutyStatus={dutyStatus}
                  operatorCoords={operatorCoords}
                  activeMission={null}
                  locationMode={locationMode}
                  onManualMove={setManualCoords}
                  height={200}
                />
              </View>
            </View>
          ) : null}

          <DemoLocationPanel />
        </ScrollView>
      </KeyboardAvoidingView>

      <ServerSettingsModal
        visible={settingsVisible}
        onClose={() => setSettingsVisible(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  flex: {
    flex: 1,
  },
  subBar: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  subBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  subBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  awakePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  awakePillText: {
    fontSize: 11,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  reconnectButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  serverButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  serverButtonText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  reconnectButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  reconnectButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink,
  },
  syncAlertStrip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.dangerBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  syncAlertText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.dangerInk,
  },
  retrySyncLink: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.dangerInk,
    textDecorationLine: 'underline',
  },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  noticeStrip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  noticeStripText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.ink,
  },
  dismissLink: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.inkMuted,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
    gap: spacing.md,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
  },
  dutyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dutyDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  dutyBadgeText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.inkSecondary,
  },
  dutyCopy: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.inkMuted,
  },
  errorBanner: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    gap: spacing.xs,
  },
  errorText: {
    fontSize: 13,
    color: colors.dangerInk,
  },
  forceSignOutButton: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  forceSignOutText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.dangerInk,
    textDecorationLine: 'underline',
  },
  primaryButton: {
    width: '100%',
    minHeight: 44,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
  },
  primaryButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  secondaryButton: {
    width: '100%',
    minHeight: 42,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: spacing.lg,
  },
  secondaryButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.inkSecondary,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  busyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  onMissionLockBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  onMissionLockText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkSecondary,
  },
  telemetrySection: {
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  rowLabel: {
    fontSize: 13,
    color: colors.inkMuted,
  },
  rowValue: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.ink,
    flexShrink: 1,
    textAlign: 'right',
  },
  telemetryWarnBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radii.input,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: incidentStatusColors.ASSIGNED,
  },
  telemetryWarnText: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.inkSecondary,
  },
  standbyMapFrame: {
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
