import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing } from '../theme';

export interface BrandMarkProps {
  size?: number;
  color?: string;
}

export function BrandMark({ size = 20, color = colors.ink }: BrandMarkProps) {
  const ringSize = Math.round(size * 0.72);
  const dotSize = Math.max(4, Math.round(size * 0.2));
  const tickLength = Math.max(3, Math.round(size * 0.16));
  const tickThickness = Math.max(1.5, Number((size * 0.09).toFixed(1)));

  return (
    <View style={[styles.markRoot, { width: size, height: size }]} accessible={false}>
      <View
        style={{
          width: ringSize,
          height: ringSize,
          borderRadius: ringSize / 2,
          borderWidth: tickThickness,
          borderColor: color,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: color,
          }}
        />
      </View>
      <View
        style={[
          styles.tick,
          {
            top: 0,
            width: tickThickness,
            height: tickLength,
            backgroundColor: color,
          },
        ]}
      />
      <View
        style={[
          styles.tick,
          {
            bottom: 0,
            width: tickThickness,
            height: tickLength,
            backgroundColor: color,
          },
        ]}
      />
      <View
        style={[
          styles.tick,
          {
            left: 0,
            width: tickLength,
            height: tickThickness,
            backgroundColor: color,
          },
        ]}
      />
      <View
        style={[
          styles.tick,
          {
            right: 0,
            width: tickLength,
            height: tickThickness,
            backgroundColor: color,
          },
        ]}
      />
    </View>
  );
}

export interface StatusPillProps {
  label: string;
  color: string;
}

export interface BrandHeaderProps {
  statusPill?: StatusPillProps;
  subtitle?: string;
  onSignOut?: () => void;
  signOutDisabled?: boolean;
  signingOut?: boolean;
}

export function BrandHeader({
  statusPill,
  subtitle,
  onSignOut,
  signOutDisabled = false,
  signingOut = false,
}: BrandHeaderProps) {
  const isDisabled = signOutDisabled || signingOut;

  return (
    <View style={styles.header}>
      <View style={styles.topRow}>
        <View style={styles.leftGroup}>
          <BrandMark size={20} color={colors.ink} />
          <Text style={styles.wordmark}>EDOS</Text>
          {statusPill ? (
            <View style={styles.pill}>
              <View style={[styles.pillDot, { backgroundColor: statusPill.color }]} />
              <Text style={styles.pillLabel} numberOfLines={1}>
                {statusPill.label}
              </Text>
            </View>
          ) : null}
        </View>

        {onSignOut ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out"
            disabled={isDisabled}
            onPress={onSignOut}
            style={({ pressed }) => [
              styles.signOutButton,
              pressed && !isDisabled ? styles.signOutPressed : null,
              isDisabled ? styles.signOutDisabled : null,
            ]}
          >
            {signingOut ? (
              <ActivityIndicator size="small" color={colors.inkSecondary} />
            ) : (
              <Text style={styles.signOutText}>Sign out</Text>
            )}
          </Pressable>
        ) : null}
      </View>

      {subtitle ? (
        <Text style={styles.subtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  markRoot: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: {
    position: 'absolute',
    borderRadius: 1,
  },
  header: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.xs,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  leftGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  wordmark: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
    flexShrink: 1,
  },
  pillDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  pillLabel: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  signOutButton: {
    minWidth: 68,
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signOutPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  signOutDisabled: {
    opacity: 0.5,
  },
  signOutText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  subtitle: {
    fontSize: 12,
    color: colors.inkMuted,
  },
});
