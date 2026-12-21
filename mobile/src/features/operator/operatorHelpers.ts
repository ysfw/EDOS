import type { OperatorDutyStatus } from '../../core/api/types';
import type { OperatorMission, OperatorMissionStatus } from '../../core/state/operatorStore';
import { operatorStatusColors } from '../../shared/theme';

export interface AlexandriaDemoPreset {
  label: string;
  lat: number;
  lon: number;
}

export const ALEXANDRIA_DEMO_PRESETS: readonly AlexandriaDemoPreset[] = [
  { label: 'Sidi Gaber', lat: 31.219, lon: 29.9465 },
  { label: 'Cleopatra', lat: 31.2175, lon: 29.951 },
  { label: 'Smouha', lat: 31.2135, lon: 29.9553 },
] as const;

export interface DutyStatusDisplay {
  label: string;
  color: string;
}

export interface ManualCoordsValidationResult {
  valid: boolean;
  error?: string;
  coords?: { lat: number; lon: number };
}

export interface NextMissionAction {
  action: 'arrive' | 'resolve';
  label: string;
  busyLabel: string;
}

export function getDutyStatusDisplay(status: OperatorDutyStatus): DutyStatusDisplay {
  switch (status) {
    case 'AVAILABLE':
      return { label: 'Available', color: operatorStatusColors.AVAILABLE };
    case 'ON_MISSION':
      return { label: 'On Mission', color: operatorStatusColors.ON_MISSION };
    case 'OFF_DUTY':
      return { label: 'Off Duty', color: operatorStatusColors.OFF_DUTY };
  }
}

export function validateManualCoords(
  latInput: string,
  lonInput: string,
): ManualCoordsValidationResult {
  const trimmedLat = latInput.trim();
  const trimmedLon = lonInput.trim();
  if (!trimmedLat || !trimmedLon) {
    return { valid: false, error: 'Enter both latitude and longitude.' };
  }

  const lat = Number(trimmedLat);
  const lon = Number(trimmedLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { valid: false, error: 'Latitude and longitude must be valid numbers.' };
  }
  if (lat < -90 || lat > 90) {
    return { valid: false, error: 'Latitude must be between -90 and 90.' };
  }
  if (lon < -180 || lon > 180) {
    return { valid: false, error: 'Longitude must be between -180 and 180.' };
  }

  return { valid: true, coords: { lat, lon } };
}

export function formatDistanceMeters(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters) || meters < 0) {
    return 'Distance unavailable';
  }
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(2)} km`;
}

export function formatOperatorTimestamp(iso: string | null): string {
  if (iso === null || iso.trim().length === 0) {
    return '--';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

export function formatCoordPair(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return 'No fix yet';
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

export function getNextMissionAction(status: OperatorMissionStatus): NextMissionAction {
  if (status === 'ASSIGNED') {
    return {
      action: 'arrive',
      label: 'Mark Arrived',
      busyLabel: 'Marking arrived...',
    };
  }
  return {
    action: 'resolve',
    label: 'Mark Resolved',
    busyLabel: 'Resolving...',
  };
}

export function buildResolutionNotice(
  resolvedIncidentId: number,
  nextMission: OperatorMission | null,
): string {
  if (nextMission !== null) {
    return `Incident #${resolvedIncidentId} resolved. Immediately dispatched to Incident #${nextMission.incidentId}.`;
  }
  return `Incident #${resolvedIncidentId} resolved. You are now Available for dispatch.`;
}
