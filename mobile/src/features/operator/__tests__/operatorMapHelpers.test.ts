/// <reference types="jest" />

import type { RouteResult } from '../../../core/routing/osrmRouter';
import type { OperatorMission } from '../../../core/state/operatorStore';
import { ALEXANDRIA_CENTER, DEFAULT_MAP_ZOOM } from '../../../shared/map/mapTypes';
import {
  buildOperatorMapScene,
  formatRouteSummary,
  resolveOperatorDisplayCoords,
} from '../operatorMapHelpers';

const MANUAL_COORDS = { lat: 31.2201, lon: 29.9482 };
const TELEMETRY_COORDS = { lat: 31.2156, lon: 29.9553 };

const BASE_MISSION: OperatorMission = {
  assignmentId: 42,
  incidentId: 108,
  operatorId: 7,
  status: 'ASSIGNED',
  assignedAt: '2026-12-21T09:00:00Z',
  arrivedAt: null,
  severity: 4,
  description: 'Multi-vehicle collision on Corniche',
  lat: 31.2244,
  lon: 29.9421,
  dispatchDistanceM: 1580,
};

const OSRM_ROUTE: RouteResult = {
  source: 'osrm',
  distanceM: 1420,
  durationSec: 185,
  fetchedAtMs: 1000,
  origin: TELEMETRY_COORDS,
  destination: { lat: 31.2244, lon: 29.9421 },
  points: [
    TELEMETRY_COORDS,
    { lat: 31.2198, lon: 29.9491 },
    { lat: 31.2244, lon: 29.9421 },
  ],
};

const FALLBACK_ROUTE: RouteResult = {
  source: 'fallback',
  distanceM: 640,
  durationSec: null,
  fetchedAtMs: 2000,
  origin: TELEMETRY_COORDS,
  destination: { lat: 31.2244, lon: 29.9421 },
  points: [TELEMETRY_COORDS, { lat: 31.2244, lon: 29.9421 }],
};

describe('operatorMapHelpers', () => {
  describe('resolveOperatorDisplayCoords', () => {
    it('returns manualCoords immediately when locationMode is manual', () => {
      expect(
        resolveOperatorDisplayCoords({
          telemetryCoords: TELEMETRY_COORDS,
          storeLat: 31.2,
          storeLon: 29.9,
          locationMode: 'manual',
          manualCoords: MANUAL_COORDS,
        }),
      ).toEqual(MANUAL_COORDS);
    });

    it('prefers telemetryCoords over store coords in gps mode', () => {
      expect(
        resolveOperatorDisplayCoords({
          telemetryCoords: TELEMETRY_COORDS,
          storeLat: 31.2,
          storeLon: 29.9,
          locationMode: 'gps',
          manualCoords: MANUAL_COORDS,
        }),
      ).toEqual(TELEMETRY_COORDS);
    });

    it('falls back to finite store coords when telemetryCoords is null in gps mode', () => {
      expect(
        resolveOperatorDisplayCoords({
          telemetryCoords: null,
          storeLat: 31.2015,
          storeLon: 29.9182,
          locationMode: 'gps',
          manualCoords: MANUAL_COORDS,
        }),
      ).toEqual({ lat: 31.2015, lon: 29.9182 });
    });

    it('returns null in gps mode when neither telemetry nor store coords are available', () => {
      expect(
        resolveOperatorDisplayCoords({
          telemetryCoords: null,
          storeLat: null,
          storeLon: null,
          locationMode: 'gps',
          manualCoords: MANUAL_COORDS,
        }),
      ).toBeNull();
    });
  });

  describe('buildOperatorMapScene', () => {
    it('builds solid route scene for OSRM route and dashed route scene for fallback', () => {
      const osrmScene = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: BASE_MISSION,
        route: OSRM_ROUTE,
        recenterTick: 0,
        locationMode: 'gps',
      });

      expect(osrmScene.routeDashed).toBe(false);
      expect(osrmScene.route).toEqual(OSRM_ROUTE.points);
      expect(osrmScene.interactive).toBe(false);
      expect(osrmScene.showLegend).toBe(true);
      expect(osrmScene.fitBoundsKey).toBe('mission-42-1-1-0');
      expect(osrmScene.incidents).toHaveLength(1);
      expect(osrmScene.operators).toHaveLength(1);
      expect(osrmScene.operators?.[0].activeIncidentId).toBe(108);

      const fallbackScene = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: BASE_MISSION,
        route: FALLBACK_ROUTE,
        recenterTick: 0,
        locationMode: 'manual',
      });

      expect(fallbackScene.routeDashed).toBe(true);
      expect(fallbackScene.route).toEqual(FALLBACK_ROUTE.points);
      expect(fallbackScene.interactive).toBe(true);
    });

    it('keeps fitBoundsKey stable across operator coordinate updates and changes it on new assignment or recenter', () => {
      const sceneA = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: BASE_MISSION,
        route: OSRM_ROUTE,
        recenterTick: 0,
        locationMode: 'gps',
      });
      const sceneB = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: { lat: 31.2165, lon: 29.954 },
        activeMission: BASE_MISSION,
        route: OSRM_ROUTE,
        recenterTick: 0,
        locationMode: 'gps',
      });
      const sceneRecentered = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: { lat: 31.2165, lon: 29.954 },
        activeMission: BASE_MISSION,
        route: OSRM_ROUTE,
        recenterTick: 1,
        locationMode: 'gps',
      });
      const sceneNextMission = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: { ...BASE_MISSION, assignmentId: 43, incidentId: 109 },
        route: null,
        recenterTick: 0,
        locationMode: 'gps',
      });

      expect(sceneA.fitBoundsKey).toBe(sceneB.fitBoundsKey);
      expect(sceneRecentered.fitBoundsKey).not.toBe(sceneA.fitBoundsKey);
      expect(sceneNextMission.fitBoundsKey).toBe('mission-43-1-0-0');
    });

    it('updates fitBoundsKey when GPS or first route loads, then stays stable across subsequent updates', () => {
      const noGpsNoRoute = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: null,
        activeMission: BASE_MISSION,
        route: null,
        recenterTick: 0,
        locationMode: 'gps',
      });
      const gpsNoRoute = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: BASE_MISSION,
        route: null,
        recenterTick: 0,
        locationMode: 'gps',
      });
      const gpsAndRoute = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: BASE_MISSION,
        route: OSRM_ROUTE,
        recenterTick: 0,
        locationMode: 'gps',
      });
      const gpsMovedAndRouteRecalculated = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: { lat: 31.217, lon: 29.953 },
        activeMission: BASE_MISSION,
        route: FALLBACK_ROUTE,
        recenterTick: 0,
        locationMode: 'gps',
      });

      expect(noGpsNoRoute.fitBoundsKey).toBe('mission-42-0-0-0');
      expect(gpsNoRoute.fitBoundsKey).toBe('mission-42-1-0-0');
      expect(gpsAndRoute.fitBoundsKey).toBe('mission-42-1-1-0');
      expect(gpsMovedAndRouteRecalculated.fitBoundsKey).toBe('mission-42-1-1-0');
    });

    it('uses mission-pending fitBoundsKey when activeMission lacks coordinates yet', () => {
      const pendingScene = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'ON_MISSION',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: { ...BASE_MISSION, lat: null, lon: null },
        route: null,
        recenterTick: 0,
        locationMode: 'gps',
      });

      expect(pendingScene.fitBoundsKey).toBe('mission-pending-42-0');
      expect(pendingScene.incidents).toEqual([]);
      expect(pendingScene.route).toEqual([]);
      expect(pendingScene.routeDashed).toBe(false);
    });

    it('builds standby scene defaulting to Alexandria when operatorCoords is null', () => {
      const noCoordsScene = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'OFF_DUTY',
        operatorCoords: null,
        activeMission: null,
        route: null,
        recenterTick: 0,
        locationMode: 'gps',
      });

      expect(noCoordsScene).toEqual({
        center: ALEXANDRIA_CENTER,
        zoom: DEFAULT_MAP_ZOOM,
        fitBoundsKey: 'standby-0',
        interactive: false,
        showLegend: true,
        operators: [],
        incidents: [],
        route: [],
        routeDashed: false,
      });

      const withCoordsScene = buildOperatorMapScene({
        operatorId: 7,
        operatorLabel: 'Unit 7',
        dutyStatus: 'AVAILABLE',
        operatorCoords: TELEMETRY_COORDS,
        activeMission: null,
        route: null,
        recenterTick: 2,
        locationMode: 'manual',
      });

      expect(withCoordsScene.center).toEqual(TELEMETRY_COORDS);
      expect(withCoordsScene.zoom).toBe(15);
      expect(withCoordsScene.fitBoundsKey).toBe('standby-2');
      expect(withCoordsScene.interactive).toBe(true);
      expect(withCoordsScene.operators).toHaveLength(1);
    });
  });

  describe('formatRouteSummary', () => {
    it('returns on-scene summary when mission status is ARRIVED', () => {
      expect(formatRouteSummary(OSRM_ROUTE, false, 'ARRIVED')).toEqual({
        badgeLabel: 'On scene',
        badgeTone: 'arrived',
        detailText: 'Arrived at incident location',
      });
    });

    it('returns loading state when calculating first route', () => {
      expect(formatRouteSummary(null, true, 'ASSIGNED')).toEqual({
        badgeLabel: 'Routing...',
        badgeTone: 'loading',
        detailText: 'Calculating street route',
      });
    });

    it('returns waiting-for-GPS state when no route and not loading', () => {
      expect(formatRouteSummary(null, false, 'ASSIGNED')).toEqual({
        badgeLabel: 'Waiting for GPS',
        badgeTone: 'loading',
        detailText: 'Acquiring unit position for route',
      });
    });

    it('formats OSRM route distance and ETA in meters/km and minutes', () => {
      expect(formatRouteSummary(OSRM_ROUTE, false, 'ASSIGNED')).toEqual({
        badgeLabel: 'Street route',
        badgeTone: 'route',
        detailText: '1.4 km · ~3 min',
      });

      expect(
        formatRouteSummary(
          { ...OSRM_ROUTE, distanceM: 420, durationSec: 40 },
          false,
          'ASSIGNED',
        ),
      ).toEqual({
        badgeLabel: 'Street route',
        badgeTone: 'route',
        detailText: '420 m · < 1 min',
      });
    });

    it('formats fallback route as direct line with offline note', () => {
      expect(formatRouteSummary(FALLBACK_ROUTE, false, 'ASSIGNED')).toEqual({
        badgeLabel: 'Direct line',
        badgeTone: 'fallback',
        detailText: '640 m (routing offline)',
      });
    });
  });
});
