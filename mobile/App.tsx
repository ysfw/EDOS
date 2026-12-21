import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from './src/core/auth/AuthContext';
import { RealtimeProvider } from './src/core/realtime/RealtimeContext';
import { TelemetryProvider } from './src/core/telemetry/TelemetryContext';
import { AuthScreen } from './src/features/auth/AuthScreen';
import { ServerSettingsModal } from './src/features/auth/ServerSettingsModal';
import { CitizenShellScreen } from './src/features/citizen/CitizenShellScreen';
import { OperatorShellScreen } from './src/features/operator/OperatorShellScreen';
import { BrandMark } from './src/shared/components/BrandHeader';
import { colors, radii, spacing } from './src/shared/theme';

function RecoveryScreen() {
  const { serverBaseUrl, retryBootstrap, forceLocalSignOut } = useAuth();
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleRetry = async () => {
    setBusy(true);
    try {
      await retryBootstrap();
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await forceLocalSignOut();
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.centeredContainer}>
      <View style={styles.recoveryCard}>
        <View style={styles.brandRow}>
          <BrandMark size={20} color={colors.ink} />
          <Text style={styles.brandName}>EDOS</Text>
        </View>

        <Text style={styles.recoveryTitle}>Server unreachable</Text>
        <Text style={styles.recoveryBody}>
          Could not verify your saved session against {serverBaseUrl.replace(/^https?:\/\//, '')}. Check your network connection or update the server address.
        </Text>

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void handleRetry()}
            style={({ pressed }) => [
              styles.primaryButton,
              pressed && !busy ? styles.primaryButtonPressed : null,
              busy ? styles.buttonDisabled : null,
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Text style={styles.primaryButtonText}>Retry</Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => setSettingsVisible(true)}
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && !busy ? styles.secondaryButtonPressed : null,
              busy ? styles.buttonDisabled : null,
            ]}
          >
            <Text style={styles.secondaryButtonText}>Server Settings</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void handleSignOut()}
            style={({ pressed }) => [
              styles.dangerOutlineButton,
              pressed && !busy ? styles.dangerOutlineButtonPressed : null,
              busy ? styles.buttonDisabled : null,
            ]}
          >
            <Text style={styles.dangerOutlineButtonText}>Sign Out</Text>
          </Pressable>
        </View>
      </View>

      <ServerSettingsModal
        visible={settingsVisible}
        onClose={() => setSettingsVisible(false)}
      />
    </SafeAreaView>
  );
}

function RootNavigator() {
  const { bootState, session } = useAuth();

  if (bootState === 'bootstrapping') {
    return (
      <SafeAreaView style={styles.centeredContainer}>
        <View style={styles.splashContent}>
          <View style={styles.splashBrand}>
            <BrandMark size={24} color={colors.ink} />
            <Text style={styles.splashTitle}>EDOS</Text>
          </View>
          <ActivityIndicator size="small" color={colors.ink} />
        </View>
      </SafeAreaView>
    );
  }

  if (bootState === 'recovery') {
    return <RecoveryScreen />;
  }

  if (bootState === 'authenticated' && session) {
    return session.role === 'OPERATOR' ? <OperatorShellScreen /> : <CitizenShellScreen />;
  }

  return <AuthScreen />;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <AuthProvider>
        <RealtimeProvider>
          <TelemetryProvider>
            <RootNavigator />
          </TelemetryProvider>
        </RealtimeProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  centeredContainer: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  splashContent: {
    alignItems: 'center',
    gap: spacing.lg,
  },
  splashBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  splashTitle: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  recoveryCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.xl,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  brandName: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
    color: colors.ink,
  },
  recoveryTitle: {
    fontSize: 18,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: colors.ink,
    marginBottom: 6,
  },
  recoveryBody: {
    fontSize: 13,
    lineHeight: 20,
    color: colors.inkMuted,
    marginBottom: spacing.lg,
  },
  actions: {
    gap: spacing.sm,
  },
  primaryButton: {
    width: '100%',
    minHeight: 42,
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
    minHeight: 40,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: spacing.lg,
  },
  secondaryButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  secondaryButtonText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  dangerOutlineButton: {
    width: '100%',
    minHeight: 40,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    backgroundColor: colors.dangerBg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: spacing.lg,
  },
  dangerOutlineButtonPressed: {
    opacity: 0.85,
  },
  dangerOutlineButtonText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.dangerInk,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
});
