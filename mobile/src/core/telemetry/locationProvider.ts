import * as Location from 'expo-location';

const DEFAULT_LOCATION_TIMEOUT_MS = 8000;

export interface LocationFix {
  lat: number;
  lon: number;
  accuracyM: number | null;
  capturedAt: string;
}

export type LocationErrorCode = 'PERMISSION_DENIED' | 'TIMEOUT' | 'UNAVAILABLE';

export class LocationProviderError extends Error {
  readonly code: LocationErrorCode;

  constructor(code: LocationErrorCode, message: string) {
    super(message);
    this.name = 'LocationProviderError';
    this.code = code;
    Object.setPrototypeOf(this, LocationProviderError.prototype);
  }
}

export async function acquireForegroundLocation(
  timeoutMs = DEFAULT_LOCATION_TIMEOUT_MS,
): Promise<LocationFix> {
  let permission: Location.LocationPermissionResponse;
  try {
    const existing = await Location.getForegroundPermissionsAsync();
    permission =
      existing.status === 'granted'
        ? existing
        : await Location.requestForegroundPermissionsAsync();
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : 'Unable to check location permission.';
    throw new LocationProviderError('UNAVAILABLE', detail);
  }

  if (permission.status !== 'granted') {
    throw new LocationProviderError(
      'PERMISSION_DENIED',
      'Location permission denied. Enable foreground location access or switch to Manual Override in Demo GPS.',
    );
  }

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(
        new LocationProviderError(
          'TIMEOUT',
          'GPS fix timed out. Ensure location services are enabled or retry.',
        ),
      );
    }, timeoutMs);
  });

  try {
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      timeoutPromise,
    ]);

    const lat = position.coords.latitude;
    const lon = position.coords.longitude;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      throw new LocationProviderError('UNAVAILABLE', 'Device returned invalid GPS coordinates.');
    }

    const accuracyM =
      typeof position.coords.accuracy === 'number' && Number.isFinite(position.coords.accuracy)
        ? position.coords.accuracy
        : null;
    const capturedAt =
      typeof position.timestamp === 'number' &&
      Number.isFinite(position.timestamp) &&
      position.timestamp > 0
        ? new Date(position.timestamp).toISOString()
        : new Date().toISOString();

    return {
      lat,
      lon,
      accuracyM,
      capturedAt,
    };
  } catch (error) {
    if (error instanceof LocationProviderError) {
      throw error;
    }
    const detail =
      error instanceof Error && error.message
        ? error.message
        : 'Unable to acquire device GPS location.';
    throw new LocationProviderError('UNAVAILABLE', detail);
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}
