import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../core/auth/AuthContext';
import { BrandHeader } from '../../shared/components/BrandHeader';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';

export function CitizenShellScreen() {
  const { session, serverBaseUrl, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  const serverHost = serverBaseUrl.replace(/^https?:\/\//, '');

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
        statusPill={{ label: 'CITIZEN', color: incidentStatusColors.ARRIVED }}
        subtitle={session ? `${session.fullName} · ${session.email}` : undefined}
        onSignOut={() => void handleSignOut()}
        signingOut={signingOut}
      />

      <ScrollView contentContainerStyle={styles.content}>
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
          <Text style={styles.placeholderText}>
            Real-time emergency incident reporting and live dispatch status tracking (Slices 2–3) will mount here.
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
