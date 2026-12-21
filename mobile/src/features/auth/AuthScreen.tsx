import React, { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../../core/auth/AuthContext';
import { MobileRole } from '../../core/auth/sessionStorage';
import { BrandMark } from '../../shared/components/BrandHeader';
import { colors, radii, spacing } from '../../shared/theme';
import { ServerSettingsModal } from './ServerSettingsModal';

type AuthMode = 'login' | 'signup';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FULL_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 255;
const MIN_SIGNUP_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72;

export function AuthScreen() {
  const { login, signup, serverBaseUrl, authNotice, clearAuthNotice } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<MobileRole>('CITIZEN');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [settingsVisible, setSettingsVisible] = useState(false);

  const visibleError = formError ?? authNotice;
  const serverDisplay = serverBaseUrl.replace(/^https?:\/\//, '');

  const clearErrors = () => {
    if (formError) setFormError(null);
    if (authNotice) clearAuthNotice();
  };

  const switchMode = (nextMode: AuthMode) => {
    if (submitting || nextMode === mode) return;
    setMode(nextMode);
    clearErrors();
  };

  const validate = (): string | null => {
    const trimmedEmail = email.trim();
    if (mode === 'signup') {
      const trimmedName = fullName.trim();
      if (trimmedName.length < 1 || trimmedName.length > MAX_FULL_NAME_LENGTH) {
        return `Full name must be between 1 and ${MAX_FULL_NAME_LENGTH} characters.`;
      }
    }
    if (!trimmedEmail || trimmedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(trimmedEmail)) {
      return 'Enter a valid email address.';
    }
    if (mode === 'signup') {
      if (
        password.trim().length === 0 ||
        password.length < MIN_SIGNUP_PASSWORD_LENGTH ||
        password.length > MAX_PASSWORD_LENGTH
      ) {
        return `Password must be between ${MIN_SIGNUP_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`;
      }
    } else if (password.trim().length === 0 || password.length > MAX_PASSWORD_LENGTH) {
      return `Password must be between 1 and ${MAX_PASSWORD_LENGTH} characters.`;
    }
    return null;
  };

  const handleSubmit = async () => {
    clearErrors();
    const validationError = validate();
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login({
          email: email.trim(),
          password,
        });
      } else {
        await signup({
          fullName: fullName.trim(),
          email: email.trim(),
          password,
          role,
        });
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Authentication failed. Check server availability.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card}>
            <View style={styles.brandRow}>
              <BrandMark size={20} color={colors.ink} />
              <Text style={styles.brandName}>EDOS</Text>
            </View>

            <View style={styles.segmentedTabs} accessibilityRole="tablist">
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: mode === 'login' }}
                disabled={submitting}
                onPress={() => switchMode('login')}
                style={[styles.tabButton, mode === 'login' ? styles.tabButtonActive : null]}
              >
                <Text style={[styles.tabText, mode === 'login' ? styles.tabTextActive : null]}>
                  Sign in
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: mode === 'signup' }}
                disabled={submitting}
                onPress={() => switchMode('signup')}
                style={[styles.tabButton, mode === 'signup' ? styles.tabButtonActive : null]}
              >
                <Text style={[styles.tabText, mode === 'signup' ? styles.tabTextActive : null]}>
                  Create account
                </Text>
              </Pressable>
            </View>

            <Text style={styles.heading}>
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </Text>
            <Text style={styles.subtitle}>
              {mode === 'login'
                ? 'Citizen incident reporting and rapid-response unit dispatch.'
                : 'Register as a Citizen reporter or rapid-response Operator.'}
            </Text>

            {visibleError ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{visibleError}</Text>
              </View>
            ) : null}

            <View style={styles.form}>
              {mode === 'signup' ? (
                <>
                  <View style={styles.field}>
                    <Text style={styles.label}>Role</Text>
                    <View style={styles.roleRow}>
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityState={{ checked: role === 'CITIZEN' }}
                        disabled={submitting}
                        onPress={() => {
                          setRole('CITIZEN');
                          clearErrors();
                        }}
                        style={[
                          styles.roleChip,
                          role === 'CITIZEN' ? styles.roleChipActive : null,
                        ]}
                      >
                        <Text
                          style={[
                            styles.roleChipText,
                            role === 'CITIZEN' ? styles.roleChipTextActive : null,
                          ]}
                        >
                          Citizen
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityState={{ checked: role === 'OPERATOR' }}
                        disabled={submitting}
                        onPress={() => {
                          setRole('OPERATOR');
                          clearErrors();
                        }}
                        style={[
                          styles.roleChip,
                          role === 'OPERATOR' ? styles.roleChipActive : null,
                        ]}
                      >
                        <Text
                          style={[
                            styles.roleChipText,
                            role === 'OPERATOR' ? styles.roleChipTextActive : null,
                          ]}
                        >
                          Operator
                        </Text>
                      </Pressable>
                    </View>
                  </View>

                  <View style={styles.field}>
                    <Text style={styles.label}>Full name</Text>
                    <TextInput
                      style={styles.input}
                      value={fullName}
                      onChangeText={(value) => {
                        setFullName(value);
                        clearErrors();
                      }}
                      placeholder="Youssef Mansour"
                      placeholderTextColor={colors.inkMuted}
                      autoCapitalize="words"
                      autoCorrect={false}
                      maxLength={MAX_FULL_NAME_LENGTH}
                      editable={!submitting}
                    />
                  </View>
                </>
              ) : null}

              <View style={styles.field}>
                <Text style={styles.label}>Email</Text>
                <TextInput
                  style={styles.input}
                  value={email}
                  onChangeText={(value) => {
                    setEmail(value);
                    clearErrors();
                  }}
                  placeholder={
                    mode === 'signup' && role === 'OPERATOR'
                      ? 'op.0001@edos.alex.eg'
                      : 'citizen.0001@edos.alex.eg'
                  }
                  placeholderTextColor={colors.inkMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  textContentType="emailAddress"
                  maxLength={MAX_EMAIL_LENGTH}
                  editable={!submitting}
                />
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Password</Text>
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={(value) => {
                    setPassword(value);
                    clearErrors();
                  }}
                  placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter password'}
                  placeholderTextColor={colors.inkMuted}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  textContentType={mode === 'signup' ? 'newPassword' : 'password'}
                  maxLength={MAX_PASSWORD_LENGTH}
                  editable={!submitting}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    if (!submitting) void handleSubmit();
                  }}
                />
              </View>

              <Pressable
                accessibilityRole="button"
                disabled={submitting}
                onPress={() => void handleSubmit()}
                style={({ pressed }) => [
                  styles.submitButton,
                  pressed && !submitting ? styles.submitButtonPressed : null,
                  submitting ? styles.submitButtonDisabled : null,
                ]}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={colors.onAccent} />
                ) : (
                  <Text style={styles.submitButtonText}>
                    {mode === 'login' ? 'Sign in' : 'Create account'}
                  </Text>
                )}
              </Pressable>
            </View>

            <View style={styles.footer}>
              <View style={styles.serverMeta}>
                <Text style={styles.serverLabel}>Server</Text>
                <Text style={styles.serverValue} numberOfLines={1}>
                  {serverDisplay}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                disabled={submitting}
                onPress={() => setSettingsVisible(true)}
                style={({ pressed }) => [
                  styles.settingsButton,
                  pressed && !submitting ? styles.settingsButtonPressed : null,
                ]}
              >
                <Text style={styles.settingsButtonText}>Server Settings</Text>
              </Pressable>
            </View>
          </View>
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
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  card: {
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
  segmentedTabs: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.chip,
    padding: 2,
    marginBottom: spacing.lg,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabButtonActive: {
    backgroundColor: colors.surface,
  },
  tabText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  tabTextActive: {
    color: colors.ink,
    fontWeight: '600',
  },
  heading: {
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: -0.4,
    color: colors.ink,
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.inkMuted,
    marginBottom: spacing.lg,
  },
  errorBanner: {
    marginBottom: spacing.lg,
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
  form: {
    gap: 14,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  roleRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  roleChip: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: spacing.md,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roleChipActive: {
    backgroundColor: colors.ink,
    borderColor: colors.ink,
  },
  roleChipText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.inkMuted,
  },
  roleChipTextActive: {
    color: colors.onAccent,
    fontWeight: '600',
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
  submitButton: {
    marginTop: 6,
    width: '100%',
    minHeight: 42,
    borderRadius: radii.button,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  submitButtonPressed: {
    backgroundColor: colors.accentHover,
  },
  submitButtonDisabled: {
    opacity: 0.6,
  },
  submitButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  footer: {
    marginTop: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  serverMeta: {
    flex: 1,
    minWidth: 0,
  },
  serverLabel: {
    fontSize: 11,
    color: colors.inkMuted,
  },
  serverValue: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  settingsButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  settingsButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  settingsButtonText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
});
