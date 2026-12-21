const EARTH_RADIUS_M = 6371000;
const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';
const DEFAULT_ROUTE_TIMEOUT_MS = 6000;
const DEFAULT_MIN_INTERVAL_MS = 10000;
const DEFAULT_MIN_DISPLACEMENT_M = 50;
const DEFAULT_JUMP_DISPLACEMENT_M = 150;
const DEFAULT_JUMP_MIN_INTERVAL_MS = 2000;
const DESTINATION_CHANGE_EPSILON_M = 1;

export interface LatLon {
  lat: number;
  lon: number;
}

export type RouteSource = 'osrm' | 'fallback';

export interface RouteResult {
  points: LatLon[];
  source: RouteSource;
  distanceM: number;
  durationSec: number | null;
  fetchedAtMs: number;
  origin: LatLon;
  destination: LatLon;
}

export interface RouteRefetchPolicy {
  minIntervalMs?: number;
  minDisplacementM?: number;
  jumpDisplacementM?: number;
  jumpMinIntervalMs?: number;
}

export interface ShouldRefetchRouteParams {
  lastRoute: RouteResult | null;
  currentOrigin: LatLon;
  currentDestination: LatLon;
  nowMs: number;
  policy?: RouteRefetchPolicy;
}

export type RouterFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FetchOsrmRouteParams {
  from: LatLon;
  to: LatLon;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: RouterFetchLike;
  baseUrl?: string;
  nowMs?: number;
}

interface OsrmRoutePayload {
  code?: unknown;
  routes?: Array<{
    distance?: unknown;
    duration?: unknown;
    geometry?: {
      coordinates?: unknown;
    };
  }>;
}

function createAbortError(): Error {
  const err = new Error('Route request aborted.');
  err.name = 'AbortError';
  return err;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceM(a: LatLon, b: LatLon): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

export function buildOsrmRouteUrl(
  from: LatLon,
  to: LatLon,
  baseUrl = DEFAULT_OSRM_BASE_URL,
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  // OSRM driving API strictly requires longitude,latitude pairs in the URL path.
  return `${cleanBase}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`;
}

export function shouldRefetchRoute({
  lastRoute,
  currentOrigin,
  currentDestination,
  nowMs,
  policy,
}: ShouldRefetchRouteParams): boolean {
  if (lastRoute === null) {
    return true;
  }

  if (haversineDistanceM(lastRoute.destination, currentDestination) > DESTINATION_CHANGE_EPSILON_M) {
    return true;
  }

  const minIntervalMs = policy?.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const minDisplacementM = policy?.minDisplacementM ?? DEFAULT_MIN_DISPLACEMENT_M;
  const jumpDisplacementM = policy?.jumpDisplacementM ?? DEFAULT_JUMP_DISPLACEMENT_M;
  const jumpMinIntervalMs = policy?.jumpMinIntervalMs ?? DEFAULT_JUMP_MIN_INTERVAL_MS;

  const elapsed = nowMs - lastRoute.fetchedAtMs;
  const movedM = haversineDistanceM(lastRoute.origin, currentOrigin);

  if (movedM >= jumpDisplacementM && elapsed >= jumpMinIntervalMs) {
    return true;
  }
  if (elapsed >= minIntervalMs && movedM >= minDisplacementM) {
    return true;
  }
  return false;
}

export function buildFallbackRoute(
  from: LatLon,
  to: LatLon,
  nowMs = Date.now(),
): RouteResult {
  return {
    points: [
      { lat: from.lat, lon: from.lon },
      { lat: to.lat, lon: to.lon },
    ],
    source: 'fallback',
    distanceM: haversineDistanceM(from, to),
    durationSec: null,
    fetchedAtMs: nowMs,
    origin: { lat: from.lat, lon: from.lon },
    destination: { lat: to.lat, lon: to.lon },
  };
}

function parseGeoJsonCoordinates(rawCoords: unknown): LatLon[] | null {
  if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
    return null;
  }

  const points: LatLon[] = [];
  for (const item of rawCoords) {
    if (!Array.isArray(item) || item.length < 2) {
      return null;
    }
    // GeoJSON coordinates are [longitude, latitude]; swap back to { lat, lon } for Leaflet.
    const lon = item[0];
    const lat = item[1];
    if (
      typeof lat !== 'number' ||
      typeof lon !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return null;
    }
    points.push({ lat, lon });
  }
  return points;
}

export async function fetchOsrmRoute({
  from,
  to,
  signal,
  timeoutMs = DEFAULT_ROUTE_TIMEOUT_MS,
  fetchImpl,
  baseUrl = DEFAULT_OSRM_BASE_URL,
  nowMs,
}: FetchOsrmRouteParams): Promise<RouteResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const fetchFn: RouterFetchLike = fetchImpl ?? fetch;
  const controller = new AbortController();
  let externallyAborted = false;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const timerId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const resolvedNow = () => nowMs ?? Date.now();

  try {
    const url = buildOsrmRouteUrl(from, to, baseUrl);
    const response = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (externallyAborted || signal?.aborted) {
      throw createAbortError();
    }

    if (response.status !== 200) {
      return buildFallbackRoute(from, to, resolvedNow());
    }

    const rawText = await response.text();
    if (externallyAborted || signal?.aborted) {
      throw createAbortError();
    }

    let parsed: OsrmRoutePayload;
    try {
      parsed = JSON.parse(rawText) as OsrmRoutePayload;
    } catch {
      return buildFallbackRoute(from, to, resolvedNow());
    }

    if (parsed.code !== 'Ok' || !Array.isArray(parsed.routes) || parsed.routes.length === 0) {
      return buildFallbackRoute(from, to, resolvedNow());
    }

    const primary = parsed.routes[0];
    const points = parseGeoJsonCoordinates(primary?.geometry?.coordinates);
    if (!points) {
      return buildFallbackRoute(from, to, resolvedNow());
    }

    const distanceM =
      typeof primary.distance === 'number' && Number.isFinite(primary.distance) && primary.distance >= 0
        ? primary.distance
        : haversineDistanceM(from, to);
    const durationSec =
      typeof primary.duration === 'number' && Number.isFinite(primary.duration) && primary.duration >= 0
        ? primary.duration
        : null;

    return {
      points,
      source: 'osrm',
      distanceM,
      durationSec,
      fetchedAtMs: resolvedNow(),
      origin: { lat: from.lat, lon: from.lon },
      destination: { lat: to.lat, lon: to.lon },
    };
  } catch (error) {
    if (externallyAborted || signal?.aborted) {
      throw createAbortError();
    }
    return buildFallbackRoute(from, to, resolvedNow());
  } finally {
    clearTimeout(timerId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
