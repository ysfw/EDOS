import type { IncidentStatus, ReportIncidentPayload } from '../../core/api/types';
import type { CitizenIncident } from '../../core/state/citizenStore';

export const ALEXANDRIA_BOUNDS = {
  minLat: 30.9,
  maxLat: 31.4,
  minLon: 29.5,
  maxLon: 30.3,
} as const;

export const MAX_INCIDENT_DESCRIPTION_LENGTH = 500;

export type CitizenFilterTab = 'active' | 'resolved' | 'all';

export interface IncidentFormInput {
  lat: number | null;
  lon: number | null;
  severity: number;
  description: string;
}

export interface IncidentFormErrors {
  location?: string;
  severity?: string;
  description?: string;
}

export interface IncidentFormValidationResult {
  valid: boolean;
  errors: IncidentFormErrors;
  payload?: ReportIncidentPayload;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function isWithinAlexandria(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return false;
  }
  return (
    lat >= ALEXANDRIA_BOUNDS.minLat &&
    lat <= ALEXANDRIA_BOUNDS.maxLat &&
    lon >= ALEXANDRIA_BOUNDS.minLon &&
    lon <= ALEXANDRIA_BOUNDS.maxLon
  );
}

export function validateIncidentForm(input: IncidentFormInput): IncidentFormValidationResult {
  const errors: IncidentFormErrors = {};

  const validLat =
    typeof input.lat === 'number' &&
    Number.isFinite(input.lat) &&
    input.lat >= -90 &&
    input.lat <= 90;
  const validLon =
    typeof input.lon === 'number' &&
    Number.isFinite(input.lon) &&
    input.lon >= -180 &&
    input.lon <= 180;

  if (!validLat || !validLon) {
    errors.location = 'Select valid GPS coordinates on the map.';
  }

  if (
    typeof input.severity !== 'number' ||
    !Number.isInteger(input.severity) ||
    input.severity < 1 ||
    input.severity > 5
  ) {
    errors.severity = 'Severity must be a whole number from 1 to 5.';
  }

  const trimmedDescription = typeof input.description === 'string' ? input.description.trim() : '';
  if (trimmedDescription.length === 0) {
    errors.description = 'Enter a brief description of the emergency.';
  } else if (trimmedDescription.length > MAX_INCIDENT_DESCRIPTION_LENGTH) {
    errors.description = `Description must be ${MAX_INCIDENT_DESCRIPTION_LENGTH} characters or fewer.`;
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: {},
    payload: {
      lat: input.lat as number,
      lon: input.lon as number,
      severity: input.severity,
      description: trimmedDescription,
    },
  };
}

export function filterCitizenIncidents(
  incidents: CitizenIncident[],
  tab: CitizenFilterTab,
): CitizenIncident[] {
  if (tab === 'active') {
    return incidents.filter((item) => item.status !== 'RESOLVED');
  }
  if (tab === 'resolved') {
    return incidents.filter((item) => item.status === 'RESOLVED');
  }
  return incidents;
}

export function formatIncidentTimestamp(iso: string | null): string {
  if (iso === null || iso.trim().length === 0) {
    return 'Pending timestamp...';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const month = SHORT_MONTHS[date.getMonth()];
  const day = date.getDate();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${month} ${day}, ${hours}:${minutes}`;
}

export function formatCoord(value: number): string {
  return Number.isFinite(value) ? value.toFixed(5) : '—';
}

export function formatAccuracy(meters: number | null): string | null {
  if (meters === null || !Number.isFinite(meters) || meters < 0) {
    return null;
  }
  return `±${Math.round(meters)}m`;
}

export function getIncidentStatusLabel(status: IncidentStatus): string {
  switch (status) {
    case 'PENDING':
      return 'Pending';
    case 'ASSIGNED':
      return 'Assigned';
    case 'ARRIVED':
      return 'Arrived';
    case 'RESOLVED':
      return 'Resolved';
  }
}
