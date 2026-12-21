import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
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

export function CitizenShellScreen() {
  const { session, serverBaseUrl, logout } = useAuth();
  const { wsStatus, citizenState, citizenIncidents, syncError } = useRealtime();
  const [signingOut, setSigningOut] = useState(false);

  const serverHost = serverBaseUrl.replace(/^https?:\/\//, '');
  const wsPill = WS_PILL_MAP[wsStatus];

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await logout();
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
        signingOut={signingOut}
      />

      <ScrollView contentContainerStyle={styles.content}>
        {syncError ? (
          <View style={styles.errorBanner} accessibilityRole="alert">
            <Text style={styles.errorText}>{syncError}</Text>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Account</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Name</Text>
            <Text style={styles.rowValue}>{session?.fullName ?? '—'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Email</Text>
            <Text style={styles.rowValue}>{session?.email ?? '—'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Role</Text>
            <View style={styles.roleBadge}>
              <Text style={styles.roleBadgeText}>CITIZEN</Text>
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Server</Text>
            <Text style={styles.rowValue}>{serverHost}</Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Citizen Workspace</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Hydrated incidents</Text>
            <Text style={styles.rowValue}>
              {citizenState.hasSyncedSnapshot ? String(citizenIncidents.length) : 'Syncing...'}
            </Text>
          </View>
          <Text style={styles.placeholderText}>
            Emergency incident reporting and live dispatch status tracking (Slice 3) will mount here.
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
  roleBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  roleBadgeText: {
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
