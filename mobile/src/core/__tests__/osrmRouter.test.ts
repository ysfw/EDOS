/// <reference types="jest" />

import {
  buildFallbackRoute,
  buildOsrmRouteUrl,
  fetchOsrmRoute,
  haversineDistanceM,
  LatLon,
  RouterFetchLike,
  shouldRefetchRoute,
} from '../routing/osrmRouter';

const ORIGIN: LatLon = { lat: 31.2156, lon: 29.9553 };
const DESTINATION: LatLon = { lat: 31.2244, lon: 29.9421 };

function mockJsonResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

describe('osrmRouter', () => {
  describe('buildOsrmRouteUrl', () => {
    it('formats origin and destination strictly as lon,lat pairs', () => {
      expect(buildOsrmRouteUrl(ORIGIN, DESTINATION)).toBe(
        'https://router.project-osrm.org/route/v1/driving/29.9553,31.2156;29.9421,31.2244?overview=full&geometries=geojson',
      );
    });

    it('strips trailing slashes from custom baseUrl', () => {
      expect(buildOsrmRouteUrl(ORIGIN, DESTINATION, 'https://osrm.local///')).toBe(
        'https://osrm.local/route/v1/driving/29.9553,31.2156;29.9421,31.2244?overview=full&geometries=geojson',
      );
    });
  });

  describe('haversineDistanceM', () => {
    it('returns 0 for identical coordinates', () => {
      expect(haversineDistanceM(ORIGIN, ORIGIN)).toBe(0);
    });

    it('computes expected great-circle distance for an Alexandria pair', () => {
      const distance = haversineDistanceM(ORIGIN, DESTINATION);
      expect(distance).toBeGreaterThan(1500);
      expect(distance).toBeLessThan(1700);
    });
  });

  describe('shouldRefetchRoute', () => {
    const baseRoute = buildFallbackRoute(ORIGIN, DESTINATION, 10000);
    const moved60m: LatLon = { lat: 31.21614, lon: 29.9553 };
    const moved25m: LatLon = { lat: 31.21582, lon: 29.9553 };
    const moved200m: LatLon = { lat: 31.2174, lon: 29.9553 };

    it('returns true when no route has been fetched yet', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: null,
          currentOrigin: ORIGIN,
          currentDestination: DESTINATION,
          nowMs: 10000,
        }),
      ).toBe(true);
    });

    it('returns true immediately when destination changes', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: ORIGIN,
          currentDestination: { lat: 31.225, lon: 29.9421 },
          nowMs: 10000,
        }),
      ).toBe(true);
    });

    it('throttles when elapsed time is below minIntervalMs for normal movement', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: moved60m,
          currentDestination: DESTINATION,
          nowMs: 19999,
        }),
      ).toBe(false);
    });

    it('throttles when movement is below minDisplacementM even after minIntervalMs', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: moved25m,
          currentDestination: DESTINATION,
          nowMs: 25000,
        }),
      ).toBe(false);
    });

    it('refetches when both minIntervalMs and minDisplacementM are satisfied', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: moved60m,
          currentDestination: DESTINATION,
          nowMs: 20000,
        }),
      ).toBe(true);
    });

    it('refetches on large jumps (>= 150m) only after the 2s debounce window', () => {
      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: moved200m,
          currentDestination: DESTINATION,
          nowMs: 11999,
        }),
      ).toBe(false);

      expect(
        shouldRefetchRoute({
          lastRoute: baseRoute,
          currentOrigin: moved200m,
          currentDestination: DESTINATION,
          nowMs: 12000,
        }),
      ).toBe(true);
    });
  });

  describe('fetchOsrmRoute', () => {
    it('converts valid GeoJSON [lon, lat] coordinates into { lat, lon } points', async () => {
      const fetchMock = jest
        .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
        .mockResolvedValueOnce(
          mockJsonResponse(200, {
            code: 'Ok',
            routes: [
              {
                distance: 1842.5,
                duration: 215.4,
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [29.9553, 31.2156],
                    [29.9491, 31.2198],
                    [29.9421, 31.2244],
                  ],
                },
              },
            ],
          }),
        );

      const result = await fetchOsrmRoute({
        from: ORIGIN,
        to: DESTINATION,
        fetchImpl: fetchMock,
        nowMs: 50000,
      });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://router.project-osrm.org/route/v1/driving/29.9553,31.2156;29.9421,31.2244?overview=full&geometries=geojson',
        expect.objectContaining({ method: 'GET' }),
      );
      expect(result).toEqual({
        source: 'osrm',
        distanceM: 1842.5,
        durationSec: 215.4,
        fetchedAtMs: 50000,
        origin: ORIGIN,
        destination: DESTINATION,
        points: [
          { lat: 31.2156, lon: 29.9553 },
          { lat: 31.2198, lon: 29.9491 },
          { lat: 31.2244, lon: 29.9421 },
        ],
      });
    });

    it.each([429, 500])('returns fallback route on HTTP %i', async (status) => {
      const fetchMock = jest
        .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
        .mockResolvedValueOnce(mockJsonResponse(status, { message: 'rate limited' }));

      const result = await fetchOsrmRoute({
        from: ORIGIN,
        to: DESTINATION,
        fetchImpl: fetchMock,
        nowMs: 60000,
      });

      expect(result.source).toBe('fallback');
      expect(result.durationSec).toBeNull();
      expect(result.points).toEqual([ORIGIN, DESTINATION]);
      expect(result.distanceM).toBeCloseTo(haversineDistanceM(ORIGIN, DESTINATION), 5);
    });

    it('returns fallback route on network error', async () => {
      const fetchMock = jest
        .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
        .mockRejectedValueOnce(new TypeError('Network request failed'));

      const result = await fetchOsrmRoute({
        from: ORIGIN,
        to: DESTINATION,
        fetchImpl: fetchMock,
        nowMs: 61000,
      });

      expect(result.source).toBe('fallback');
      expect(result.durationSec).toBeNull();
      expect(result.points).toEqual([ORIGIN, DESTINATION]);
    });

    it('returns fallback route on internal timeout', async () => {
      jest.useFakeTimers();
      try {
        const fetchMock = jest
          .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
          .mockImplementationOnce(
            (_url, init) =>
              new Promise((_resolve, reject) => {
                init?.signal?.addEventListener(
                  'abort',
                  () => {
                    const err = new Error('Aborted');
                    err.name = 'AbortError';
                    reject(err);
                  },
                  { once: true },
                );
              }),
          );

        const promise = fetchOsrmRoute({
          from: ORIGIN,
          to: DESTINATION,
          timeoutMs: 6000,
          fetchImpl: fetchMock,
          nowMs: 62000,
        });

        jest.advanceTimersByTime(6000);
        const result = await promise;

        expect(result.source).toBe('fallback');
        expect(result.durationSec).toBeNull();
        expect(result.points).toEqual([ORIGIN, DESTINATION]);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['malformed JSON', 'not-json{'],
      ['non-Ok OSRM code', { code: 'NoRoute', routes: [] }],
      [
        'fewer than 2 coordinates',
        {
          code: 'Ok',
          routes: [{ distance: 10, duration: 5, geometry: { coordinates: [[29.95, 31.21]] } }],
        },
      ],
      [
        'invalid coordinate values',
        {
          code: 'Ok',
          routes: [
            {
              distance: 100,
              duration: 10,
              geometry: {
                coordinates: [
                  [29.9553, 31.2156],
                  ['bad', 999],
                ],
              },
            },
          ],
        },
      ],
    ])('returns fallback route on %s', async (_label, body) => {
      const fetchMock = jest
        .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
        .mockResolvedValueOnce(mockJsonResponse(200, body));

      const result = await fetchOsrmRoute({
        from: ORIGIN,
        to: DESTINATION,
        fetchImpl: fetchMock,
        nowMs: 63000,
      });

      expect(result.source).toBe('fallback');
      expect(result.durationSec).toBeNull();
      expect(result.points).toEqual([ORIGIN, DESTINATION]);
    });

    it('re-throws AbortError instead of returning fallback when external signal aborts', async () => {
      const controller = new AbortController();
      const fetchMock = jest
        .fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>()
        .mockImplementationOnce(
          (_url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => {
                  const err = new Error('Aborted');
                  err.name = 'AbortError';
                  reject(err);
                },
                { once: true },
              );
            }),
        );

      const promise = fetchOsrmRoute({
        from: ORIGIN,
        to: DESTINATION,
        signal: controller.signal,
        fetchImpl: fetchMock,
      });

      controller.abort();

      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('throws immediately without invoking fetch when external signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      const fetchMock = jest.fn<ReturnType<RouterFetchLike>, Parameters<RouterFetchLike>>();

      await expect(
        fetchOsrmRoute({
          from: ORIGIN,
          to: DESTINATION,
          signal: controller.signal,
          fetchImpl: fetchMock,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
