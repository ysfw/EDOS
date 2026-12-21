import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { OperatorMission } from '../../core/state/operatorStore';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';
import {
  formatCoordPair,
  formatDistanceMeters,
  formatOperatorTimestamp,
  getNextMissionAction,
} from './operatorHelpers';

export interface ActiveMissionCardProps {
  mission: OperatorMission;
  busyAction: 'arrive' | 'resolve' | null;
  errorMessage: string | null;
  onMarkArrived: () => void;
  onMarkResolved: () => void;
  mapSlot?: React.ReactNode;
}

export function ActiveMissionCard({
  mission,
  busyAction,
  errorMessage,
  onMarkArrived,
  onMarkResolved,
  mapSlot,
}: ActiveMissionCardProps) {
  const statusColor = incidentStatusColors[mission.status];
  const nextAction = getNextMissionAction(mission.status);
  const isBusy = busyAction !== null;

  const handlePrimaryAction = () => {
    if (isBusy) return;
    if (nextAction.action === 'arrive') {
      onMarkArrived();
    } else {
      onMarkResolved();
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.headerTitles}>
          <Text style={[styles.incidentTitle, styles.tabular]} numberOfLines={1}>
            Incident #{mission.incidentId}
          </Text>
          <Text style={[styles.assignmentSubtitle, styles.tabular]} numberOfLines={1}>
            Assignment #{mission.assignmentId}
          </Text>
        </View>
        <View style={[styles.statusPill, { backgroundColor: statusColor }]}>
          <Text style={styles.statusPillText}>{mission.status}</Text>
        </View>
      </View>

      {mapSlot ? <View style={styles.mapSlotWrapper}>{mapSlot}</View> : null}

      <View style={styles.metaSection}>
        <View style={styles.metaRow}>
          <Text style={styles.metaLabel}>Severity</Text>
          <View style={styles.severityBadge}>
            <Text style={[styles.severityText, styles.tabular]}>
              Severity: {mission.severity !== null ? `${mission.severity}/5` : '--/5'}
            </Text>
          </View>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.metaLabel}>Dispatch distance</Text>
          <Text style={[styles.metaValue, styles.tabular]}>
            {formatDistanceMeters(mission.dispatchDistanceM)}
          </Text>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.metaLabel}>Coordinates</Text>
          <Text style={[styles.metaValue, styles.tabular]}>
            {formatCoordPair(mission.lat, mission.lon)}
          </Text>
        </View>

        <View style={styles.metaRow}>
          <Text style={styles.metaLabel}>Assigned at</Text>
          <Text style={[styles.metaValue, styles.tabular]}>
            {formatOperatorTimestamp(mission.assignedAt)}
          </Text>
        </View>

        {mission.arrivedAt !== null ? (
          <View style={styles.metaRow}>
            <Text style={styles.metaLabel}>Arrived at</Text>
            <Text style={[styles.metaValue, styles.tabular]}>
              {formatOperatorTimestamp(mission.arrivedAt)}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.descriptionBlock}>
        <Text style={styles.metaLabel}>Description</Text>
        <Text style={styles.descriptionText}>
          {mission.description ?? 'No description provided'}
        </Text>
      </View>

      {errorMessage ? (
        <View style={styles.errorBanner} accessibilityRole="alert">
          <Text style={styles.errorText}>{errorMessage}</Text>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={nextAction.label}
        disabled={isBusy}
        onPress={handlePrimaryAction}
        style={({ pressed }) => [
          styles.primaryButton,
          pressed && !isBusy ? styles.primaryButtonPressed : null,
          isBusy ? styles.primaryButtonDisabled : null,
        ]}
      >
        {isBusy ? (
          <View style={styles.busyRow}>
            <ActivityIndicator size="small" color={colors.onAccent} />
            <Text style={styles.primaryButtonText}>{nextAction.busyLabel}</Text>
          </View>
        ) : (
          <Text style={styles.primaryButtonText}>{nextAction.label}</Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerTitles: {
    gap: 2,
    flexShrink: 1,
  },
  incidentTitle: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: colors.ink,
  },
  assignmentSubtitle: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  statusPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  statusPillText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.onAccent,
  },
  mapSlotWrapper: {
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  metaSection: {
    gap: spacing.sm,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  metaLabel: {
    fontSize: 13,
    color: colors.inkMuted,
  },
  metaValue: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.ink,
    flexShrink: 1,
    textAlign: 'right',
  },
  severityBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.chip,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  severityText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  descriptionBlock: {
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 4,
  },
  descriptionText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.inkSecondary,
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
  primaryButtonDisabled: {
    opacity: 0.6,
  },
  busyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.onAccent,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
