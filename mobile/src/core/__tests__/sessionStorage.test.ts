/// <reference types="jest" />

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import * as SecureStore from 'expo-secure-store';
import {
  AuthSession,
  decodeJwtPayload,
  isJwtExpired,
  loadSession,
  saveSession,
} from '../auth/sessionStorage';

const mockedSecureStore = jest.mocked(SecureStore);
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encodeUtf8(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return bytes;
}

function toBase64Url(obj: unknown): string {
  const bytes = encodeUtf8(JSON.stringify(obj));
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64URL_ALPHABET[(triple >> 12) & 0x3f];
    if (hasB1) out += BASE64URL_ALPHABET[(triple >> 6) & 0x3f];
    if (hasB2) out += BASE64URL_ALPHABET[triple & 0x3f];
  }
  return out;
}

function makeToken(payload: unknown): string {
  const header = toBase64Url({ alg: 'HS256', typ: 'JWT' });
  const body = toBase64Url(payload);
  return `${header}.${body}.signature`;
}

describe('sessionStorage', () => {
  describe('decodeJwtPayload', () => {
    it('decodes standard JWT payload claims', () => {
      const token = makeToken({ sub: '42', email: 'citizen.0001@edos.alex.eg', role: 'CITIZEN', exp: 2000000000 });
      expect(decodeJwtPayload(token)).toEqual({
        sub: '42',
        email: 'citizen.0001@edos.alex.eg',
        role: 'CITIZEN',
        exp: 2000000000,
      });
    });

    it('decodes base64url payloads containing - and _ characters and UTF-8 text', () => {
      const payload = {
        sub: '7',
        note: '>>>???>>>???é',
        exp: 2000000000,
      };
      const encoded = toBase64Url(payload);
      expect(encoded).toContain('-');
      expect(encoded).toContain('_');

      const token = `${toBase64Url({ alg: 'HS256' })}.${encoded}.sig`;
      expect(decodeJwtPayload(token)).toEqual(payload);
    });

    it('returns null for malformed tokens or non-object JSON payloads', () => {
      expect(decodeJwtPayload('')).toBeNull();
      expect(decodeJwtPayload('only-one-part')).toBeNull();
      expect(decodeJwtPayload('a.b')).toBeNull();
      expect(decodeJwtPayload('a.b.c.d')).toBeNull();
      expect(decodeJwtPayload('a.!!!.c')).toBeNull();
      expect(decodeJwtPayload(makeToken(['not', 'an', 'object']))).toBeNull();
      expect(decodeJwtPayload(makeToken('string-payload'))).toBeNull();
    });
  });

  describe('isJwtExpired', () => {
    const nowMs = 1_750_000_000_000;
    const nowSec = nowMs / 1000;

    it('returns false for a valid token with future exp', () => {
      const token = makeToken({ sub: '1', exp: nowSec + 3600 });
      expect(isJwtExpired(token, nowMs)).toBe(false);
    });

    it('returns true for a token with past or current exp', () => {
      expect(isJwtExpired(makeToken({ sub: '1', exp: nowSec - 1 }), nowMs)).toBe(true);
      expect(isJwtExpired(makeToken({ sub: '1', exp: nowSec }), nowMs)).toBe(true);
    });

    it('fails closed (returns true) when exp is missing, non-numeric, or token is malformed', () => {
      expect(isJwtExpired(makeToken({ sub: '1' }), nowMs)).toBe(true);
      expect(isJwtExpired(makeToken({ sub: '1', exp: '9999999999' }), nowMs)).toBe(true);
      expect(isJwtExpired('not.a.jwt', nowMs)).toBe(true);
      expect(isJwtExpired('', nowMs)).toBe(true);
    });
  });

  describe('SecureStore role guards', () => {
    it('rejects saving an ADMIN session', async () => {
      const adminSession = {
        token: makeToken({ sub: '1', role: 'ADMIN', exp: 2000000000 }),
        userId: 1,
        fullName: 'Admin User',
        email: 'admin.0001@edos.alex.eg',
        role: 'ADMIN',
      } as unknown as AuthSession;

      await expect(saveSession(adminSession)).rejects.toThrow(/CITIZEN or OPERATOR/i);
      expect(mockedSecureStore.setItemAsync).not.toHaveBeenCalled();
    });

    it('clears and returns null when stored session has ADMIN role or invalid JSON', async () => {
      mockedSecureStore.getItemAsync.mockResolvedValueOnce(
        JSON.stringify({
          token: 'abc',
          userId: 1,
          fullName: 'Admin',
          email: 'admin@edos.alex.eg',
          role: 'ADMIN',
        }),
      );
      expect(await loadSession()).toBeNull();
      expect(mockedSecureStore.deleteItemAsync).toHaveBeenCalledTimes(1);

      mockedSecureStore.getItemAsync.mockResolvedValueOnce('{broken-json');
      expect(await loadSession()).toBeNull();
      expect(mockedSecureStore.deleteItemAsync).toHaveBeenCalledTimes(2);
    });
  });
});
