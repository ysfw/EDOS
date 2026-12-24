import type { OperatorDutyStatus } from '../../core/api/types';
import type { LatLon, RouteResult } from '../../core/routing/osrmRouter';
import type { OperatorMission, OperatorMissionStatus } from '../../core/state/operatorStore';
import type { LocationMode } from '../../core/telemetry/TelemetryContext';
import {
  ALEXANDRIA_CENTER,
  DEFAULT_MAP_ZOOM,
  MapScenePayload,
} from '../../shared/map/mapTypes';

export interface ResolveOperatorCoordsParams {
  telemetryCoords: LatLon | null;
  storeLat: number | null;
  storeLon: number | null;
  locationMode: LocationMode;
  manualCoords: LatLon;
}

export interface BuildOperatorMapSceneParams {
  operatorId: number;
  operatorLabel: string;
  dutyStatus: OperatorDutyStatus;
  operatorCoords: LatLon | null;
  activeMission: OperatorMission | null;
  route: RouteResult | null;
  recenterTick: number;
  locationMode: LocationMode;
}

export type RouteSummaryTone = 'route' | 'fallback' | 'arrived' | 'loading';

export interface RouteSummaryDisplay {
  badgeLabel: string;
  badgeTone: RouteSummaryTone;
  detailText: string;
}

function isValidCoord(lat: number | null, lon: number | null): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function resolveOperatorDisplayCoords({
  telemetryCoords,
  storeLat,
  storeLon,
  locationMode,
  manualCoords,
}: ResolveOperatorCoordsParams): LatLon | null {
  if (locationMode === 'manual') {
    return { lat: manualCoords.lat, lon: manualCoords.lon };
  }
  if (telemetryCoords && isValidCoord(telemetryCoords.lat, telemetryCoords.lon)) {
    return { lat: telemetryCoords.lat, lon: telemetryCoords.lon };
  }
  if (isValidCoord(storeLat, storeLon)) {
    return { lat: storeLat as number, lon: storeLon as number };
  }
  return null;
}

export function buildOperatorMapScene({
  operatorId,
  operatorLabel,
  dutyStatus,
  operatorCoords,
  activeMission,
  route,
  recenterTick,
  locationMode,
}: BuildOperatorMapSceneParams): MapScenePayload {
  const operators = operatorCoords
    ? [
        {
          id: operatorId,
          dutyStatus,
          lat: operatorCoords.lat,
          lon: operatorCoords.lon,
          label: operatorLabel,
          activeIncidentId: activeMission?.incidentId ?? null,
        },
      ]
    : [];

  if (
    activeMission !== null &&
    activeMission.lat !== null &&
    activeMission.lon !== null
  ) {
    // Encode binary GPS/route readiness so the camera re-fits once when each first arrives, then stays stable across updates.
    const hasOperator = operatorCoords !== null ? 1 : 0;
    const hasRoute = route !== null && route.points.length >= 2 ? 1 : 0;
    return {
      center: { lat: activeMission.lat, lon: activeMission.lon },
      zoom: 15,
      fitBoundsKey: `mission-${activeMission.assignmentId}-${hasOperator}-${hasRoute}-${recenterTick}`,
      interactive: locationMode === 'manual',
      showLegend: true,
      operators,
      incidents: [
        {
          id: activeMission.incidentId,
          status: activeMission.status,
          severity: activeMission.severity ?? 3,
          lat: activeMission.lat,
          lon: activeMission.lon,
          description: activeMission.description,
          operatorId: activeMission.operatorId,
        },
      ],
      route: route?.points ?? [],
      routeDashed: route?.source === 'fallback',
    };
  }

  return {
    center: operatorCoords ?? { lat: ALEXANDRIA_CENTER.lat, lon: ALEXANDRIA_CENTER.lon },
    zoom: operatorCoords ? 15 : DEFAULT_MAP_ZOOM,
    fitBoundsKey:
      activeMission !== null
        ? `mission-pending-${activeMission.assignmentId}-${recenterTick}`
        : `standby-${recenterTick}`,
    interactive: locationMode === 'manual',
    showLegend: true,
    operators,
    incidents: [],
    route: [],
    routeDashed: false,
  };
}

function formatCompactDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) {
    return '0 m';
  }
  if (distanceM < 1000) {
    return `${Math.round(distanceM)} m`;
  }
  return `${(distanceM / 1000).toFixed(1)} km`;
}

export function formatRouteSummary(
  route: RouteResult | null,
  loading: boolean,
  missionStatus: OperatorMissionStatus,
): RouteSummaryDisplay {
  if (missionStatus === 'ARRIVED') {
    return {
      badgeLabel: 'On scene',
      badgeTone: 'arrived',
      detailText: 'Arrived at incident location',
    };
  }

  if (loading && !route) {
    return {
      badgeLabel: 'Routing...',
      badgeTone: 'loading',
      detailText: 'Calculating street route',
    };
  }

  if (!route) {
    return {
      badgeLabel: 'Waiting for GPS',
      badgeTone: 'loading',
      detailText: 'Acquiring unit position for route',
    };
  }

  const dist = formatCompactDistance(route.distanceM);

  if (route.source === 'osrm') {
    if (route.durationSec === null || !Number.isFinite(route.durationSec)) {
      return {
        badgeLabel: 'Street route',
        badgeTone: 'route',
        detailText: dist,
      };
    }
    const eta =
      route.durationSec < 60
        ? '< 1 min'
        : `~${Math.round(route.durationSec / 60)} min`;
    return {
      badgeLabel: 'Street route',
      badgeTone: 'route',
      detailText: `${dist} · ${eta}`,
    };
  }

  return {
    badgeLabel: 'Direct line',
    badgeTone: 'fallback',
    detailText: `${dist} (routing offline)`,
  };
}
