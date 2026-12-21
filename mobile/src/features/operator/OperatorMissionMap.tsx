import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { OperatorDutyStatus } from '../../core/api/types';
import {
  fetchOsrmRoute,
  LatLon,
  RouteResult,
  shouldRefetchRoute,
} from '../../core/routing/osrmRouter';
import type { OperatorMission } from '../../core/state/operatorStore';
import type { LocationMode } from '../../core/telemetry/TelemetryContext';
import { LeafletMapView } from '../../shared/map/LeafletMapView';
import { colors, incidentStatusColors, operatorStatusColors, radii, spacing } from '../../shared/theme';
import { formatCoordPair } from './operatorHelpers';
import {
  buildOperatorMapScene,
  formatRouteSummary,
  RouteSummaryTone,
} from './operatorMapHelpers';

const TONE_COLORS: Record<RouteSummaryTone, string> = {
  route: operatorStatusColors.ON_MISSION,
  fallback: incidentStatusColors.ASSIGNED,
  arrived: incidentStatusColors.ARRIVED,
  loading: incidentStatusColors.RESOLVED,
};

export interface OperatorMissionMapProps {
  operatorId: number;
  operatorLabel: string;
  dutyStatus: OperatorDutyStatus;
  operatorCoords: LatLon | null;
  activeMission: OperatorMission | null;
  locationMode: LocationMode;
  onManualMove?: (lat: number, lon: number) => void;
  height?: number;
}

export function OperatorMissionMap({
  operatorId,
  operatorLabel,
  dutyStatus,
  operatorCoords,
  activeMission,
  locationMode,
  onManualMove,
  height,
}: OperatorMissionMapProps) {
  const [route, setRoute] = useState<RouteResult | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(false);
  const [recenterTick, setRecenterTick] = useState(0);

  const mountedRef = useRef(true);
  const lastRouteRef = useRef<RouteResult | null>(null);
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const cancelInFlightRoute = useCallback(() => {
    requestIdRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelInFlightRoute();
    };
  }, [cancelInFlightRoute]);

  const assignmentId = activeMission?.assignmentId ?? null;
  const missionStatus = activeMission?.status ?? null;
  const missionLat = activeMission?.lat ?? null;
  const missionLon = activeMission?.lon ?? null;
  const opLat = operatorCoords?.lat ?? null;
  const opLon = operatorCoords?.lon ?? null;

  useEffect(() => {
    cancelInFlightRoute();
    lastRouteRef.current = null;
    setRoute(null);
    setLoadingRoute(false);
  }, [assignmentId, cancelInFlightRoute]);

  useEffect(() => {
    if (missionStatus === 'ARRIVED') {
      cancelInFlightRoute();
      lastRouteRef.current = null;
      setRoute(null);
      setLoadingRoute(false);
    }
  }, [cancelInFlightRoute, missionStatus]);

  const runRouteFetch = useCallback(
    async (from: LatLon, to: LatLon) => {
      cancelInFlightRoute();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestIdRef.current;

      setLoadingRoute(true);
      try {
        const result = await fetchOsrmRoute({
          from,
          to,
          signal: controller.signal,
        });
        if (!mountedRef.current || requestIdRef.current !== reqId) {
          return;
        }
        lastRouteRef.current = result;
        setRoute(result);
        setLoadingRoute(false);
      } catch {
        // External abort from mission switch, newer fetch, or unmount: keep current state untouched.
        if (mountedRef.current && requestIdRef.current === reqId) {
          setLoadingRoute(false);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [cancelInFlightRoute],
  );

  useEffect(() => {
    if (
      assignmentId === null ||
      missionStatus !== 'ASSIGNED' ||
      missionLat === null ||
      missionLon === null ||
      opLat === null ||
      opLon === null
    ) {
      return;
    }

    const origin: LatLon = { lat: opLat, lon: opLon };
    const destination: LatLon = { lat: missionLat, lon: missionLon };

    if (
      !shouldRefetchRoute({
        lastRoute: lastRouteRef.current,
        currentOrigin: origin,
        currentDestination: destination,
        nowMs: Date.now(),
      })
    ) {
      return;
    }

    void runRouteFetch(origin, destination);
  }, [assignmentId, missionLat, missionLon, missionStatus, opLat, opLon, runRouteFetch]);

  const handleRetryRoute = useCallback(() => {
    if (
      missionStatus !== 'ASSIGNED' ||
      missionLat === null ||
      missionLon === null ||
      opLat === null ||
      opLon === null
    ) {
      return;
    }
    void runRouteFetch({ lat: opLat, lon: opLon }, { lat: missionLat, lon: missionLon });
  }, [missionLat, missionLon, missionStatus, opLat, opLon, runRouteFetch]);

  const mapScene = useMemo(
    () =>
      buildOperatorMapScene({
        operatorId,
        operatorLabel,
        dutyStatus,
        operatorCoords,
        activeMission,
        route,
        recenterTick,
        locationMode,
      }),
    [
      activeMission,
      dutyStatus,
      locationMode,
      operatorCoords,
      operatorId,
      operatorLabel,
      recenterTick,
      route,
    ],
  );

  const effectiveHeight = height ?? (activeMission !== null ? 260 : 200);
  const routeSummary =
    activeMission !== null
      ? formatRouteSummary(route, loadingRoute, activeMission.status)
      : null;

  return (
    <View style={styles.container}>
      {locationMode === 'manual' ? (
        <View style={styles.manualHintBar}>
          <View style={styles.manualHintDot} />
          <Text style={styles.manualHintText}>Manual mode: tap map to move unit</Text>
        </View>
      ) : null}

      <LeafletMapView
        scene={mapScene}
        height={effectiveHeight}
        onMapPress={locationMode === 'manual' ? onManualMove : undefined}
      />

      <View style={styles.footerBar}>
        {routeSummary ? (
          <View style={styles.footerLeft}>
            <View
              style={[
                styles.routePill,
                { backgroundColor: TONE_COLORS[routeSummary.badgeTone] },
              ]}
            >
              <Text style={styles.routePillText}>{routeSummary.badgeLabel}</Text>
            </View>
            <Text style={[styles.detailText, styles.tabular]} numberOfLines={1}>
              {routeSummary.detailText}
            </Text>
          </View>
        ) : (
          <View style={styles.footerLeft}>
            <Text style={[styles.detailText, styles.tabular]} numberOfLines={1}>
              {formatCoordPair(opLat, opLon)}
            </Text>
          </View>
        )}

        <View style={styles.footerActions}>
          {activeMission?.status === 'ASSIGNED' && route?.source === 'fallback' && !loadingRoute ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleRetryRoute}
              style={styles.retryButton}
            >
              <Text style={styles.retryButtonText}>Retry route</Text>
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Recenter map"
            onPress={() => setRecenterTick((prev) => prev + 1)}
            style={({ pressed }) => [
              styles.recenterButton,
              pressed ? styles.recenterButtonPressed : null,
            ]}
          >
            <Text style={styles.recenterButtonText}>Recenter</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    backgroundColor: colors.surface,
  },
  manualHintBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    backgroundColor: colors.surfaceMuted,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  manualHintDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: incidentStatusColors.ASSIGNED,
  },
  manualHintText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  footerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  routePill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radii.pill,
    flexShrink: 0,
  },
  routePillText: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.onAccent,
  },
  detailText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
    flexShrink: 1,
  },
  footerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 0,
  },
  retryButton: {
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  retryButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: operatorStatusColors.ON_MISSION,
    textDecorationLine: 'underline',
  },
  recenterButton: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radii.chip,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  recenterButtonPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  recenterButtonText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.inkSecondary,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
