import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useAuth } from '../../core/auth/AuthContext';
import { deriveWsUrl, normalizeBaseUrl } from '../../core/config/serverConfig';
import { colors, radii, spacing } from '../../shared/theme';

export interface ServerSettingsModalProps {
  visible: boolean;
  onClose: () => void;
}

export function ServerSettingsModal({ visible, onClose }: ServerSettingsModalProps) {
  const { serverBaseUrl, updateServerBaseUrl, resetServerBaseUrl } = useAuth();
  const [draftUrl, setDraftUrl] = useState(serverBaseUrl);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setDraftUrl(serverBaseUrl);
      setError(null);
    }
  }, [serverBaseUrl, visible]);

  const preview = useMemo(() => {
    try {
      const normalized = normalizeBaseUrl(draftUrl);
      return {
        restUrl: normalized,
        wsUrl: deriveWsUrl(normalized),
        valid: true as const,
      };
    } catch {
      return {
        restUrl: null,
        wsUrl: null,
        valid: false as const,
      };
    }
  }, [draftUrl]);

  const busy = saving || resetting;

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      await updateServerBaseUrl(draftUrl);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to server.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setResetting(true);
    try {
      const defaultUrl = await resetServerBaseUrl();
      setDraftUrl(defaultUrl);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset server address.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!busy) onClose();
      }}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.card}>
          <Text style={styles.title}>Server Settings</Text>
          <Text style={styles.subtitle}>
            Enter your EDOS backend LAN host or URL. The server health endpoint is verified before saving.
          </Text>

          {error ? (
            <View style={styles.errorBanner} accessibilityRole="alert">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <View style={styles.field}>
            <Text style={styles.label}>Server address</Text>
            <TextInput
              style={styles.input}
              value={draftUrl}
              onChangeText={(value) => {
                setDraftUrl(value);
                if (error) setError(null);
              }}
              placeholder="192.168.1.10:8080"
              placeholderTextColor={colors.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              editable={!busy}
              returnKeyType="done"
              onSubmitEditing={() => {
                if (!busy) void handleSave();
              }}
            />
          </View>

          <View style={styles.previewBox}>
            <Text style={styles.previewLabel}>Derived WebSocket URL</Text>
            <Text style={styles.previewValue} numberOfLines={2}>
              {preview.valid ? preview.wsUrl : 'Enter a valid host or URL'}
            </Text>
          </View>

          <View style={styles.primaryActions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void handleSave()}
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && !busy ? styles.primaryButtonPressed : null,
                busy ? styles.buttonDisabled : null,
              ]}
            >
              {saving ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <Text style={styles.primaryButtonText}>Test & Save</Text>
              )}
            </Pressable>
          </View>

          <View style={styles.secondaryActions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void handleReset()}
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && !busy ? styles.secondaryButtonPressed : null,
                busy ? styles.buttonDisabled : null,
              ]}
            >
              {resetting ? (
                <ActivityIndicator size="small" color={colors.inkSecondary} />
              ) : (
                <Text style={styles.secondaryButtonText}>Reset Default</Text>
              )}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onClose}
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && !busy ? styles.secondaryButtonPressed : null,
                busy ? styles.buttonDisabled : null,
              ]}
            >
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: colors.surface,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
    gap: spacing.md,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  subtitle: {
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
  },
  errorText: {
    fontSize: 13,
    color: colors.dangerInk,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  input: {
    width: '100%',
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.input,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 14,
  },
  previewBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 2,
  },
  previewLabel: {
    fontSize: 11,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  previewValue: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  primaryActions: {
    marginTop: spacing.xs,
  },
  primaryButton: {
    width: '100%',
    minHeight: 42,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
  },
  primaryButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  secondaryActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  secondaryButton: {
    flex: 1,
    minHeight: 38,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  secondaryButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  secondaryButtonText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
});
