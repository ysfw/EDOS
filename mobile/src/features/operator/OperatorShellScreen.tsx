import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OperatorDutyStatus } from '../../core/api/types';
import { useAuth } from '../../core/auth/AuthContext';
import { useRealtime } from '../../core/realtime/RealtimeContext';
import { WsConnectionStatus } from '../../core/realtime/wsTypes';
import { BrandHeader } from '../../shared/components/BrandHeader';
import {
  colors,
  incidentStatusColors,
  operatorStatusColors,
  radii,
  spacing,
} from '../../shared/theme';

const WS_PILL_MAP: Record<WsConnectionStatus, { label: string; color: string }> = {
  connected: { label: 'Live', color: operatorStatusColors.AVAILABLE },
  connecting: { label: 'Connecting', color: incidentStatusColors.ASSIGNED },
  reconnecting: { label: 'Reconnecting', color: incidentStatusColors.ASSIGNED },
  disconnected: { label: 'Offline', color: operatorStatusColors.OFF_DUTY },
  superseded: { label: 'Superseded', color: operatorStatusColors.OFF_DUTY },
};

export function OperatorShellScreen() {
  const { session, operatorDutyStatus, serverBaseUrl, logout } = useAuth();
  const { wsStatus, reconnectWs, operatorState, syncError } = useRealtime();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const activeMission = operatorState.activeMission;
  const dutyStatus: OperatorDutyStatus =
    activeMission !== null
      ? 'ON_MISSION'
      : operatorState.hasSyncedDuty
        ? operatorState.dutyStatus
        : (operatorDutyStatus ?? operatorState.dutyStatus);
  const dutyColor = operatorStatusColors[dutyStatus];
  const isOnMission = dutyStatus === 'ON_MISSION';
  const serverHost = serverBaseUrl.replace(/^https?:\/\//, '');
  const wsPill = WS_PILL_MAP[wsStatus];
  const bannerError = signOutError ?? syncError;

  const handleSignOut = async () => {
    setSignOutError(null);
    setSigningOut(true);
    try {
      await logout();
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : 'Unable to sign out right now.');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <BrandHeader
        statusPill={wsPill}
        subtitle={session ? `${session.fullName} · ${session.email}` : undefined}
        onSignOut={() => void handleSignOut()}
        signOutDisabled={isOnMission}
        signingOut={signingOut}
      />

      <ScrollView contentContainerStyle={styles.content}>
        {bannerError ? (
          <View style={styles.errorBanner} accessibilityRole="alert">
            <Text style={styles.errorText}>{bannerError}</Text>
          </View>
        ) : null}

        {wsStatus === 'disconnected' ? (
          <View style={styles.reconnectBar}>
            <Text style={styles.reconnectText}>Real-time dispatch stream is offline.</Text>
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
          </View>
        ) : null}

        {isOnMission ? (
          <View style={styles.noticeBanner}>
            <View style={[styles.noticeDot, { backgroundColor: operatorStatusColors.ON_MISSION }]} />
            <Text style={styles.noticeText}>
              Sign out is disabled while ON_MISSION. Resolve your active mission before signing out.
            </Text>
          </View>
        ) : null}

        {activeMission ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Active Mission</Text>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Assignment</Text>
              <Text style={styles.rowValue}>#{activeMission.assignmentId}</Text>
            </View>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Incident</Text>
              <Text style={styles.rowValue}>#{activeMission.incidentId}</Text>
            </View>
            <View style={styles.row}>
              <Text style={styles.rowLabel}>Status</Text>
              <View style={styles.dutyBadge}>
                <View
                  style={[
                    styles.dutyDot,
                    { backgroundColor: incidentStatusColors[activeMission.status] },
                  ]}
                />
                <Text style={styles.dutyBadgeText}>{activeMission.status}</Text>
              </View>
            </View>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Unit Profile</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Operator</Text>
            <Text style={styles.rowValue}>{session?.fullName ?? '—'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Email</Text>
            <Text style={styles.rowValue}>{session?.email ?? '—'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Duty status</Text>
            <View style={styles.dutyBadge}>
              <View style={[styles.dutyDot, { backgroundColor: dutyColor }]} />
              <Text style={styles.dutyBadgeText}>{dutyStatus}</Text>
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Server</Text>
            <Text style={styles.rowValue}>{serverHost}</Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Operator Workspace</Text>
          <Text style={styles.placeholderText}>
            Duty controls, live GPS telemetry, Arrive/Resolve actions, and incident map routing (Slices 4 and 5) will mount here.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  errorBanner: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
  },
  errorText: {
    fontSize: 13,
    color: colors.dangerInk,
  },
  reconnectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  reconnectText: {
    flex: 1,
    fontSize: 12.5,
    color: colors.inkSecondary,
  },
  reconnectButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  reconnectButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  reconnectButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.ink,
  },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  noticeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  noticeText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.inkSecondary,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
    gap: spacing.md,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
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
    fontSize: 11,
    fontWeight: '600',
    color: colors.inkSecondary,
  },
  placeholderText: {
    fontSize: 13,
    lineHeight: 20,
    color: colors.inkSecondary,
  },
});
