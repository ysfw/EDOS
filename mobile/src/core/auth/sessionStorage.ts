import * as SecureStore from 'expo-secure-store';

const SESSION_STORAGE_KEY = 'edos_auth_session';
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export type UserRole = 'CITIZEN' | 'OPERATOR' | 'ADMIN';
export type MobileRole = 'CITIZEN' | 'OPERATOR';

export interface AuthSession {
  token: string;
  userId: number;
  fullName: string;
  email: string;
  role: MobileRole;
}

function decodeBase64UrlToBytes(input: string): number[] | null {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  if (normalized.length === 0 || normalized.length % 4 === 1) {
    return null;
  }
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const bytes: number[] = [];

  for (let i = 0; i < padded.length; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(padded[i]);
    const c2 = BASE64_ALPHABET.indexOf(padded[i + 1]);
    const isPad3 = padded[i + 2] === '=';
    const isPad4 = padded[i + 3] === '=';
    const c3 = isPad3 ? 0 : BASE64_ALPHABET.indexOf(padded[i + 2]);
    const c4 = isPad4 ? 0 : BASE64_ALPHABET.indexOf(padded[i + 3]);

    if (c1 < 0 || c2 < 0 || c3 < 0 || c4 < 0) {
      return null;
    }
    if (isPad3 && !isPad4) {
      return null;
    }
    if ((isPad3 || isPad4) && i + 4 < padded.length) {
      return null;
    }

    const triple = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    bytes.push((triple >> 16) & 0xff);
    if (!isPad3) {
      bytes.push((triple >> 8) & 0xff);
    }
    if (!isPad4) {
      bytes.push(triple & 0xff);
    }
  }

  return bytes;
}

function decodeUtf8(bytes: number[]): string | null {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return null;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
    } else {
      return null;
    }
  }
  return out;
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  if (typeof token !== 'string') {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null;
  }

  const bytes = decodeBase64UrlToBytes(parts[1]);
  if (!bytes) {
    return null;
  }
  const json = decodeUtf8(bytes);
  if (!json) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function isJwtExpired(token: string, nowMs = Date.now()): boolean {
  const payload = decodeJwtPayload(token);
  if (!payload) {
    return true;
  }
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    return true;
  }
  return exp * 1000 <= nowMs;
}

export function isMobileRole(value: unknown): value is MobileRole {
  return value === 'CITIZEN' || value === 'OPERATOR';
}

function isValidAuthSession(value: unknown): value is AuthSession {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.token === 'string' &&
    candidate.token.trim().length > 0 &&
    typeof candidate.userId === 'number' &&
    Number.isSafeInteger(candidate.userId) &&
    candidate.userId > 0 &&
    typeof candidate.fullName === 'string' &&
    candidate.fullName.trim().length > 0 &&
    typeof candidate.email === 'string' &&
    candidate.email.trim().length > 0 &&
    isMobileRole(candidate.role)
  );
}

export async function loadSession(): Promise<AuthSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isValidAuthSession(parsed)) {
      await clearSession();
      return null;
    }
    return parsed;
  } catch {
    await clearSession().catch(() => undefined);
    return null;
  }
}

export async function saveSession(session: AuthSession): Promise<void> {
  if (!isValidAuthSession(session)) {
    throw new Error('Only valid CITIZEN or OPERATOR sessions can be stored.');
  }
  await SecureStore.setItemAsync(SESSION_STORAGE_KEY, JSON.stringify(session));
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_STORAGE_KEY);
}
