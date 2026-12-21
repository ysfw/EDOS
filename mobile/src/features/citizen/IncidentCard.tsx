import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { CitizenIncident } from '../../core/state/citizenStore';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';
import { formatIncidentTimestamp, getIncidentStatusLabel } from './citizenHelpers';

export interface IncidentCardProps {
  incident: CitizenIncident;
  onPress: (incidentId: number) => void;
}

export function IncidentCard({ incident, onPress }: IncidentCardProps) {
  const statusColor = incidentStatusColors[incident.status];
  const statusLabel = getIncidentStatusLabel(incident.status);
  const timestampText = formatIncidentTimestamp(incident.createdAt);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Incident ${incident.incidentId}, ${statusLabel}, severity ${incident.severity} of 5`}
      onPress={() => onPress(incident.incidentId)}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      <View style={styles.topRow}>
        <Text style={[styles.title, styles.tabular]} numberOfLines={1}>
          Incident #{incident.incidentId}
        </Text>
        <View style={[styles.statusPill, { backgroundColor: statusColor }]}>
          <Text style={styles.statusPillText}>{statusLabel}</Text>
        </View>
      </View>

      {incident.description !== null ? (
        <Text style={styles.description} numberOfLines={2}>
          {incident.description}
        </Text>
      ) : (
        <Text style={styles.descriptionPending} numberOfLines={1}>
          Loading description...
        </Text>
      )}

      <View style={styles.footerRow}>
        <View style={styles.metaGroup}>
          <View style={styles.severityBadge}>
            <Text style={[styles.severityText, styles.tabular]}>
              Severity: {incident.severity}/5
            </Text>
          </View>
          {incident.operatorId !== null ? (
            <Text style={[styles.metaText, styles.tabular]} numberOfLines={1}>
              Operator #{incident.operatorId}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.timestampText, styles.tabular]} numberOfLines={1}>
          {timestampText}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  cardPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
    flexShrink: 1,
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
  description: {
    fontSize: 13.5,
    lineHeight: 19,
    color: colors.inkSecondary,
  },
  descriptionPending: {
    fontSize: 13,
    fontStyle: 'italic',
    color: colors.inkMuted,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  metaGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  severityBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radii.chip,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
  },
  severityText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  metaText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
    flexShrink: 1,
  },
  timestampText: {
    fontSize: 11.5,
    color: colors.inkMuted,
    flexShrink: 0,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
