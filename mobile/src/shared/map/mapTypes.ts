import type { IncidentStatus, OperatorDutyStatus } from '../../core/api/types';

export const ALEXANDRIA_CENTER = { lat: 31.2156, lon: 29.9553 } as const;
export const DEFAULT_MAP_ZOOM = 12;

export interface MapCoordinate {
  lat: number;
  lon: number;
}

export interface MapIncidentMarker {
  id: number;
  status: IncidentStatus;
  severity: number;
  lat: number;
  lon: number;
  label?: string;
  description?: string | null;
  operatorId?: number | null;
}

export interface MapOperatorMarker {
  id: number;
  dutyStatus: OperatorDutyStatus;
  lat: number;
  lon: number;
  label?: string;
  activeIncidentId?: number | null;
}

export interface MapPickerPin {
  lat: number;
  lon: number;
  severity?: number;
}

export interface MapScenePayload {
  center?: MapCoordinate;
  zoom?: number;
  fitBoundsKey?: string;
  interactive?: boolean;
  showLegend?: boolean;
  incidents?: MapIncidentMarker[];
  operators?: MapOperatorMarker[];
  route?: MapCoordinate[];
  routeDashed?: boolean;
  pickerPin?: MapPickerPin | null;
}

export type MapInboundMessage =
  | { type: 'ready' }
  | { type: 'map_press'; lat: number; lon: number }
  | { type: 'tile_error'; count: number }
  | { type: 'init_error'; message: string };

function clampSeverity(severity: number): number {
  if (!Number.isFinite(severity)) {
    return 1;
  }
  return Math.min(5, Math.max(1, Math.round(severity)));
}

export function getIncidentPinDiameter(status: IncidentStatus, severity: number): number {
  if (status === 'RESOLVED') {
    return 22;
  }
  return 24 + clampSeverity(severity) * 2;
}

export function getIncidentZIndex(status: IncidentStatus, severity: number): number {
  if (status === 'PENDING') {
    return 300 + clampSeverity(severity) * 10;
  }
  return 100;
}

export function getOperatorZIndex(dutyStatus: OperatorDutyStatus): number {
  return dutyStatus === 'ON_MISSION' ? 500 : 200;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildInjectSceneScript(scene: MapScenePayload): string {
  // Escape JS line separators so injected payloads cannot terminate string literals early.
  const serialized = JSON.stringify(scene)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `(function(){if(window.__edosApplyScene){window.__edosApplyScene(${serialized});}})();true;`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseMapWebViewMessage(raw: string): MapInboundMessage | null {
  if (typeof raw !== 'string') {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }

  if (parsed.type === 'ready') {
    return { type: 'ready' };
  }

  if (parsed.type === 'map_press') {
    if (
      !isFiniteNumber(parsed.lat) ||
      !isFiniteNumber(parsed.lon) ||
      parsed.lat < -90 ||
      parsed.lat > 90 ||
      parsed.lon < -180 ||
      parsed.lon > 180
    ) {
      return null;
    }
    return { type: 'map_press', lat: parsed.lat, lon: parsed.lon };
  }

  if (parsed.type === 'tile_error') {
    if (!isFiniteNumber(parsed.count) || parsed.count < 0) {
      return null;
    }
    return { type: 'tile_error', count: parsed.count };
  }

  if (parsed.type === 'init_error') {
    if (typeof parsed.message !== 'string' || parsed.message.trim().length === 0) {
      return null;
    }
    return { type: 'init_error', message: parsed.message };
  }

  return null;
}
