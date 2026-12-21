import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, IncidentStatus } from '../../core/api/types';
import { useAuth } from '../../core/auth/AuthContext';
import { useRealtime } from '../../core/realtime/RealtimeContext';
import { INCIDENT_STATUS_RANK } from '../../core/state/citizenStore';
import { LeafletMapView } from '../../shared/map/LeafletMapView';
import { MapScenePayload } from '../../shared/map/mapTypes';
import { colors, incidentStatusColors, radii, spacing } from '../../shared/theme';
import {
  formatCoord,
  formatIncidentTimestamp,
  getIncidentStatusLabel,
} from './citizenHelpers';

const TIMELINE_STAGES: ReadonlyArray<{
  status: IncidentStatus;
  title: string;
}> = [
  { status: 'PENDING', title: 'Reported (Pending)' },
  { status: 'ASSIGNED', title: 'Operator Assigned' },
  { status: 'ARRIVED', title: 'Operator Arrived' },
  { status: 'RESOLVED', title: 'Incident Resolved' },
];

export interface IncidentDetailViewProps {
  incidentId: number;
  onBack: () => void;
}

export function IncidentDetailView({ incidentId, onBack }: IncidentDetailViewProps) {
  const { apiClient } = useAuth();
  const { citizenIncidents, dispatchCitizen } = useRealtime();

  const incident = useMemo(
    () => citizenIncidents.find((item) => item.incidentId === incidentId) ?? null,
    [citizenIncidents, incidentId],
  );

  const [loadingMetadata, setLoadingMetadata] = useState(false);
  const [backfillError, setBackfillError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const attemptedIdsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchMetadata = useCallback(
    async (targetId: number) => {
      setLoadingMetadata(true);
      setBackfillError(null);
      try {
        const fetched = await apiClient.getIncident(targetId);
        if (!mountedRef.current) return;
        dispatchCitizen({ type: 'incident_created', incident: fetched });
      } catch (error) {
        if (!mountedRef.current) return;
        if (error instanceof ApiError && error.kind === 'HTTP' && error.status === 401) {
          return;
        }
        setBackfillError(
          error instanceof Error ? error.message : 'Unable to load incident details.',
        );
      } finally {
        if (mountedRef.current) {
          setLoadingMetadata(false);
        }
      }
    },
    [apiClient, dispatchCitizen],
  );

  const needsBackfill =
    incident === null || incident.description === null || incident.createdAt === null;

  useEffect(() => {
    if (!needsBackfill || attemptedIdsRef.current.has(incidentId)) {
      return;
    }
    attemptedIdsRef.current.add(incidentId);
    void fetchMetadata(incidentId);
  }, [fetchMetadata, incidentId, needsBackfill]);

  const mapScene = useMemo<MapScenePayload>(() => {
    if (!incident) {
      return { interactive: false };
    }
    return {
      center: { lat: incident.lat, lon: incident.lon },
      zoom: 15,
      interactive: false,
      incidents: [
        {
          id: incident.incidentId,
          status: incident.status,
          severity: incident.severity,
          lat: incident.lat,
          lon: incident.lon,
          description: incident.description,
          operatorId: incident.operatorId,
        },
      ],
    };
  }, [incident]);

  const currentRank = incident ? INCIDENT_STATUS_RANK[incident.status] : -1;

  const getStageTimestamp = (stage: IncidentStatus): string | null => {
    if (!incident) return null;
    switch (stage) {
      case 'PENDING':
        return incident.createdAt;
      case 'ASSIGNED':
        return incident.assignedAt;
      case 'ARRIVED':
        return incident.arrivedAt;
      case 'RESOLVED':
        return incident.resolvedAt;
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to reports"
          onPress={onBack}
          style={({ pressed }) => [
            styles.backButton,
            pressed ? styles.backButtonPressed : null,
          ]}
        >
          <Text style={styles.backButtonText}>Back</Text>
        </Pressable>

        <Text style={[styles.topBarTitle, styles.tabular]} numberOfLines={1}>
          Incident #{incidentId}
        </Text>

        {incident ? (
          <View
            style={[
              styles.headerStatusPill,
              { backgroundColor: incidentStatusColors[incident.status] },
            ]}
          >
            <Text style={styles.headerStatusText}>
              {getIncidentStatusLabel(incident.status)}
            </Text>
          </View>
        ) : (
          <View style={styles.topBarSpacer} />
        )}
      </View>

      {incident ? (
        <>
          <View style={styles.mapFrame}>
            <LeafletMapView scene={mapScene} height={220} />
          </View>

          <ScrollView contentContainerStyle={styles.scrollContent}>
            {backfillError ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{backfillError}</Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={loadingMetadata}
                  onPress={() => void fetchMetadata(incidentId)}
                >
                  <Text style={styles.retryLink}>Retry</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Incident Details</Text>

              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Status</Text>
                <Text style={styles.metaValue}>{getIncidentStatusLabel(incident.status)}</Text>
              </View>

              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Severity</Text>
                <View style={styles.severityBadge}>
                  <Text style={[styles.severityText, styles.tabular]}>
                    Severity: {incident.severity}/5
                  </Text>
                </View>
              </View>

              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Coordinates</Text>
                <Text style={[styles.metaValue, styles.tabular]}>
                  {formatCoord(incident.lat)}, {formatCoord(incident.lon)}
                </Text>
              </View>

              {incident.operatorId !== null ? (
                <View style={styles.operatorBox}>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Assigned unit</Text>
                    <Text style={[styles.metaValue, styles.tabular]}>
                      Operator #{incident.operatorId}
                    </Text>
                  </View>
                  <Text style={styles.operatorNote}>
                    Live unit location is visible on the Admin map only.
                  </Text>
                </View>
              ) : null}

              <View style={styles.descriptionBlock}>
                <Text style={styles.metaLabel}>Description</Text>
                {incident.description !== null ? (
                  <Text style={styles.descriptionText}>{incident.description}</Text>
                ) : (
                  <Text style={styles.descriptionPending}>Loading description...</Text>
                )}
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Dispatch Timeline</Text>
              <View style={styles.timeline}>
                {TIMELINE_STAGES.map((stage, index) => {
                  const stageRank = INCIDENT_STATUS_RANK[stage.status];
                  const reached = currentRank >= stageRank;
                  const nextReached =
                    index < TIMELINE_STAGES.length - 1 &&
                    currentRank >= INCIDENT_STATUS_RANK[TIMELINE_STAGES[index + 1].status];
                  const stageColor = incidentStatusColors[stage.status];
                  const rawTimestamp = getStageTimestamp(stage.status);
                  const timestampDisplay = reached
                    ? formatIncidentTimestamp(rawTimestamp)
                    : 'Waiting';

                  return (
                    <View key={stage.status} style={styles.timelineRow}>
                      <View style={styles.timelineRail}>
                        <View
                          style={[
                            styles.timelineDot,
                            reached
                              ? { backgroundColor: stageColor, borderColor: stageColor }
                              : styles.timelineDotPending,
                          ]}
                        />
                        {index < TIMELINE_STAGES.length - 1 ? (
                          <View
                            style={[
                              styles.timelineLine,
                              nextReached ? { backgroundColor: stageColor } : null,
                            ]}
                          />
                        ) : null}
                      </View>

                      <View style={styles.timelineContent}>
                        <Text
                          style={[
                            styles.timelineTitle,
                            reached ? styles.timelineTitleReached : styles.timelineTitlePending,
                          ]}
                        >
                          {stage.title}
                        </Text>
                        <Text style={[styles.timelineTimestamp, styles.tabular]}>
                          {timestampDisplay}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          </ScrollView>
        </>
      ) : (
        <View style={styles.emptyState}>
          {loadingMetadata ? (
            <>
              <ActivityIndicator size="small" color={colors.ink} />
              <Text style={styles.emptyText}>Loading incident #{incidentId}...</Text>
            </>
          ) : (
            <View style={styles.errorBanner} accessibilityRole="alert">
              <Text style={styles.errorText}>
                {backfillError ?? 'Incident details could not be loaded.'}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void fetchMetadata(incidentId)}
              >
                <Text style={styles.retryLink}>Retry</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  topBar: {
    height: 50,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  backButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  backButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  backButtonText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  topBarTitle: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: colors.ink,
    flexShrink: 1,
  },
  topBarSpacer: {
    width: 64,
  },
  headerStatusPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  headerStatusText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.onAccent,
  },
  mapFrame: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  scrollContent: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  errorBanner: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderRadius: radii.input,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    color: colors.dangerInk,
  },
  retryLink: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.dangerInk,
    textDecorationLine: 'underline',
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
  operatorBox: {
    padding: 10,
    borderRadius: radii.input,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 4,
  },
  operatorNote: {
    fontSize: 11.5,
    color: colors.inkMuted,
  },
  descriptionBlock: {
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 6,
  },
  descriptionText: {
    fontSize: 13.5,
    lineHeight: 20,
    color: colors.inkSecondary,
  },
  descriptionPending: {
    fontSize: 13,
    fontStyle: 'italic',
    color: colors.inkMuted,
  },
  timeline: {
    gap: 0,
  },
  timelineRow: {
    flexDirection: 'row',
    gap: spacing.md,
    minHeight: 46,
  },
  timelineRail: {
    width: 16,
    alignItems: 'center',
  },
  timelineDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    marginTop: 3,
  },
  timelineDotPending: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
  },
  timelineLine: {
    flex: 1,
    width: 2,
    backgroundColor: colors.border,
    marginVertical: 2,
  },
  timelineContent: {
    flex: 1,
    paddingBottom: spacing.md,
    gap: 2,
  },
  timelineTitle: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  timelineTitleReached: {
    color: colors.ink,
  },
  timelineTitlePending: {
    color: colors.inkMuted,
    fontWeight: '500',
  },
  timelineTimestamp: {
    fontSize: 12,
    color: colors.inkMuted,
  },
  emptyState: {
    flex: 1,
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  emptyText: {
    fontSize: 13,
    color: colors.inkMuted,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
