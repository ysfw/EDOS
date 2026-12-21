/// <reference types="jest" />

import { buildLeafletHtml } from '../map/leafletHtml';
import {
  buildInjectSceneScript,
  escapeHtml,
  getIncidentPinDiameter,
  getIncidentZIndex,
  getOperatorZIndex,
  parseMapWebViewMessage,
} from '../map/mapTypes';

describe('mapBridge', () => {
  describe('getIncidentPinDiameter', () => {
    it('returns 22 for RESOLVED regardless of severity', () => {
      expect(getIncidentPinDiameter('RESOLVED', 1)).toBe(22);
      expect(getIncidentPinDiameter('RESOLVED', 5)).toBe(22);
    });

    it('scales 26..34 for severities 1..5 and clamps out-of-range values', () => {
      expect(getIncidentPinDiameter('PENDING', 1)).toBe(26);
      expect(getIncidentPinDiameter('ASSIGNED', 2)).toBe(28);
      expect(getIncidentPinDiameter('ARRIVED', 3)).toBe(30);
      expect(getIncidentPinDiameter('PENDING', 4)).toBe(32);
      expect(getIncidentPinDiameter('PENDING', 5)).toBe(34);
      expect(getIncidentPinDiameter('PENDING', 0)).toBe(26);
      expect(getIncidentPinDiameter('PENDING', -3)).toBe(26);
      expect(getIncidentPinDiameter('PENDING', 10)).toBe(34);
      expect(getIncidentPinDiameter('PENDING', Number.NaN)).toBe(26);
    });
  });

  describe('z-index helpers', () => {
    it('ranks PENDING incidents above non-PENDING and scales by clamped severity', () => {
      expect(getIncidentZIndex('PENDING', 1)).toBe(310);
      expect(getIncidentZIndex('PENDING', 5)).toBe(350);
      expect(getIncidentZIndex('PENDING', 9)).toBe(350);
      expect(getIncidentZIndex('ASSIGNED', 5)).toBe(100);
      expect(getIncidentZIndex('ARRIVED', 5)).toBe(100);
      expect(getIncidentZIndex('RESOLVED', 5)).toBe(100);
    });

    it('ranks ON_MISSION operators above AVAILABLE and OFF_DUTY', () => {
      expect(getOperatorZIndex('ON_MISSION')).toBe(500);
      expect(getOperatorZIndex('AVAILABLE')).toBe(200);
      expect(getOperatorZIndex('OFF_DUTY')).toBe(200);
    });
  });

  describe('escapeHtml', () => {
    it('neutralizes HTML special characters', () => {
      expect(escapeHtml(`<img src="x" onerror='alert(1)&'>`)).toBe(
        '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&amp;&#39;&gt;',
      );
    });
  });

  describe('buildInjectSceneScript', () => {
    it('escapes U+2028/U+2029 and produces executable JS invoking window.__edosApplyScene', () => {
      const script = buildInjectSceneScript({
        center: { lat: 31.2156, lon: 29.9553 },
        zoom: 14,
        incidents: [
          {
            id: 7,
            status: 'PENDING',
            severity: 5,
            lat: 31.2156,
            lon: 29.9553,
            description: 'Line1\u2028Line2\u2029End',
          },
        ],
      });

      expect(script).toContain('window.__edosApplyScene');
      expect(script).not.toContain('\u2028');
      expect(script).not.toContain('\u2029');
      expect(script).toContain('\\u2028');
      expect(script).toContain('\\u2029');

      let captured: unknown = null;
      const fakeWindow = {
        __edosApplyScene: (arg: unknown) => {
          captured = arg;
        },
      };
      const runner = new Function('window', script);
      runner(fakeWindow);
      expect(captured).toMatchObject({
        zoom: 14,
        incidents: [{ id: 7, description: 'Line1\u2028Line2\u2029End' }],
      });
    });
  });

  describe('parseMapWebViewMessage', () => {
    it('accepts valid ready, map_press, tile_error, and init_error messages', () => {
      expect(parseMapWebViewMessage(JSON.stringify({ type: 'ready' }))).toEqual({ type: 'ready' });
      expect(
        parseMapWebViewMessage(JSON.stringify({ type: 'map_press', lat: 31.2001, lon: 29.9187 })),
      ).toEqual({ type: 'map_press', lat: 31.2001, lon: 29.9187 });
      expect(parseMapWebViewMessage(JSON.stringify({ type: 'tile_error', count: 3 }))).toEqual({
        type: 'tile_error',
        count: 3,
      });
      expect(
        parseMapWebViewMessage(JSON.stringify({ type: 'init_error', message: 'Leaflet missing' })),
      ).toEqual({ type: 'init_error', message: 'Leaflet missing' });
    });

    it('rejects malformed JSON, non-finite or out-of-range coords, and unknown types', () => {
      expect(parseMapWebViewMessage('{bad-json')).toBeNull();
      expect(parseMapWebViewMessage('null')).toBeNull();
      expect(parseMapWebViewMessage(JSON.stringify({ type: 'unknown' }))).toBeNull();
      expect(
        parseMapWebViewMessage(JSON.stringify({ type: 'map_press', lat: 95, lon: 29.9 })),
      ).toBeNull();
      expect(
        parseMapWebViewMessage(JSON.stringify({ type: 'map_press', lat: 31.2, lon: '29.9' })),
      ).toBeNull();
      expect(
        parseMapWebViewMessage(JSON.stringify({ type: 'map_press', lat: null, lon: 29.9 })),
      ).toBeNull();
      expect(parseMapWebViewMessage(JSON.stringify({ type: 'tile_error', count: -1 }))).toBeNull();
      expect(parseMapWebViewMessage(JSON.stringify({ type: 'init_error', message: '   ' }))).toBeNull();
    });
  });

  describe('buildLeafletHtml', () => {
    it('includes Leaflet 1.9.4 assets, OSM tile URL, and scene bridge hook', () => {
      const html = buildLeafletHtml();
      expect(html).toContain('leaflet@1.9.4/dist/leaflet.css');
      expect(html).toContain('leaflet@1.9.4/dist/leaflet.js');
      expect(html).toContain('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png');
      expect(html).toContain('window.__edosApplyScene');
      expect(html).toContain('tileerror');
    });
  });
});
