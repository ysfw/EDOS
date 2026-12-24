/// <reference types="jest" />

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}));

import { deriveWsUrl, getDefaultServerBaseUrl, normalizeBaseUrl } from '../config/serverConfig';

describe('serverConfig', () => {
  describe('normalizeBaseUrl', () => {
    it('prepends http:// and appends :8080 for bare IP or hostname', () => {
      expect(normalizeBaseUrl('192.168.1.50')).toBe('http://192.168.1.50:8080');
      expect(normalizeBaseUrl('localhost')).toBe('http://localhost:8080');
    });

    it('preserves explicit port when scheme is omitted', () => {
      expect(normalizeBaseUrl('192.168.1.50:9090')).toBe('http://192.168.1.50:9090');
      expect(normalizeBaseUrl('localhost:80')).toBe('http://localhost');
    });

    it('does not append :8080 when scheme is explicitly provided without port', () => {
      expect(normalizeBaseUrl('http://192.168.1.50')).toBe('http://192.168.1.50');
      expect(normalizeBaseUrl('https://edos.alex.eg')).toBe('https://edos.alex.eg');
    });

    it('trims surrounding whitespace and strips trailing slashes and paths', () => {
      expect(normalizeBaseUrl('  http://10.0.2.2:8080///  ')).toBe('http://10.0.2.2:8080');
      expect(normalizeBaseUrl('https://edos.alex.eg:8443/api/auth/login?x=1#top')).toBe(
        'https://edos.alex.eg:8443',
      );
      expect(normalizeBaseUrl('  192.168.1.20:8080/api/  ')).toBe('http://192.168.1.20:8080');
    });

    it('rejects empty input, internal whitespace, unsupported schemes, and malformed hosts', () => {
      expect(() => normalizeBaseUrl('')).toThrow(/empty/i);
      expect(() => normalizeBaseUrl('   ')).toThrow(/empty/i);
      expect(() => normalizeBaseUrl('http://bad host:8080')).toThrow(/spaces/i);
      expect(() => normalizeBaseUrl('ftp://192.168.1.50')).toThrow(/http:\/\/ or https:\/\//i);
      expect(() => normalizeBaseUrl('ws://192.168.1.50:8080')).toThrow(/http:\/\/ or https:\/\//i);
      expect(() => normalizeBaseUrl('javascript:alert(1)')).toThrow(/http:\/\/ or https:\/\//i);
      expect(() => normalizeBaseUrl('http://')).toThrow();
      expect(() => normalizeBaseUrl('https:///api')).toThrow();
      expect(() => normalizeBaseUrl('http://:8080')).toThrow();
      expect(() => normalizeBaseUrl('http://user:pass@192.168.1.50:8080')).toThrow(/credentials/i);
      expect(() => normalizeBaseUrl('http://bad..host')).toThrow(/hostname/i);
    });
  });

  describe('deriveWsUrl', () => {
    it('converts http:// to ws:// and appends /ws', () => {
      expect(deriveWsUrl('http://10.0.2.2:8080')).toBe('ws://10.0.2.2:8080/ws');
      expect(deriveWsUrl('192.168.1.50')).toBe('ws://192.168.1.50:8080/ws');
    });

    it('converts https:// to wss:// and appends /ws', () => {
      expect(deriveWsUrl('https://edos.alex.eg/api/')).toBe('wss://edos.alex.eg/ws');
      expect(deriveWsUrl('https://edos.alex.eg:8443')).toBe('wss://edos.alex.eg:8443/ws');
    });
  });

  describe('getDefaultServerBaseUrl', () => {
    const originalEnvUrl = process.env.EXPO_PUBLIC_API_BASE_URL;

    afterEach(() => {
      if (originalEnvUrl === undefined) {
        delete process.env.EXPO_PUBLIC_API_BASE_URL;
      } else {
        process.env.EXPO_PUBLIC_API_BASE_URL = originalEnvUrl;
      }
    });

    it('returns normalized EXPO_PUBLIC_API_BASE_URL when valid', () => {
      process.env.EXPO_PUBLIC_API_BASE_URL = ' 192.168.1.14:8080/ ';
      expect(getDefaultServerBaseUrl()).toBe('http://192.168.1.14:8080');
    });

    it('falls back cleanly to platform default when EXPO_PUBLIC_API_BASE_URL is malformed', () => {
      process.env.EXPO_PUBLIC_API_BASE_URL = 'ftp://invalid host';
      expect(() => getDefaultServerBaseUrl()).not.toThrow();
      expect(getDefaultServerBaseUrl()).toBe('http://localhost:8080');
    });
  });
});
