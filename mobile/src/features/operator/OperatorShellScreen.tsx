import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OperatorDutyStatus } from '../../core/api/types';
import { useAuth } from '../../core/auth/AuthContext';
import { BrandHeader } from '../../shared/components/BrandHeader';
import { colors, operatorStatusColors, radii, spacing } from '../../shared/theme';

const DUTY_LABELS: Record<OperatorDutyStatus, string> = {
  AVAILABLE: 'Available',
  ON_MISSION: 'On mission',
  OFF_DUTY: 'Off duty',
};

export function OperatorShellScreen() {
  const { session, operatorDutyStatus, serverBaseUrl, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const dutyStatus: OperatorDutyStatus = operatorDutyStatus ?? 'OFF_DUTY';
  const dutyColor = operatorStatusColors[dutyStatus];
  const isOnMission = dutyStatus === 'ON_MISSION';
  const serverHost = serverBaseUrl.replace(/^https?:\/\//, '');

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
        statusPill={{ label: DUTY_LABELS[dutyStatus], color: dutyColor }}
        subtitle={session ? `${session.fullName} · ${session.email}` : undefined}
        onSignOut={() => void handleSignOut()}
        signOutDisabled={isOnMission}
        signingOut={signingOut}
      />

      <ScrollView contentContainerStyle={styles.content}>
        {signOutError ? (
          <View style={styles.errorBanner} accessibilityRole="alert">
            <Text style={styles.errorText}>{signOutError}</Text>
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
            Real-time mission dispatch, live GPS telemetry, and incident map routing (Slices 2, 4, and 5) will mount here.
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
