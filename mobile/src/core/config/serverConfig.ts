import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const SERVER_BASE_URL_KEY = 'edos_server_base_url';
const DEFAULT_PORT = '8080';
const SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;
const HOST_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const IPV6_HOST_RE = /^\[[0-9a-fA-F:]+\]$/;

function isValidHostname(hostname: string): boolean {
  if (!hostname) {
    return false;
  }
  if (IPV6_HOST_RE.test(hostname)) {
    return true;
  }
  if (hostname.endsWith('.') || hostname.startsWith('.')) {
    return false;
  }
  const labels = hostname.split('.');
  return labels.every((label) => HOST_LABEL_RE.test(label));
}

export function getDefaultServerBaseUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_BASE_URL?.trim();
  if (envUrl) {
    try {
      return normalizeBaseUrl(envUrl);
    } catch {
      // Ignore malformed build-time env values so startup falls back cleanly.
    }
  }
  return Platform.OS === 'android' ? 'http://10.0.2.2:8080' : 'http://localhost:8080';
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Server address cannot be empty.');
  }
  if (/\s/.test(trimmed)) {
    throw new Error('Server address must not contain spaces.');
  }

  const schemeMatch = SCHEME_PREFIX_RE.exec(trimmed);
  const hasExplicitScheme = schemeMatch !== null;
  if (hasExplicitScheme) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      throw new Error('Server URL must use http:// or https://.');
    }
    // WHATWG URL collapses extra slashes after "://" (e.g. "https:///api" -> host "api").
    const afterScheme = trimmed.slice(schemeMatch[0].length);
    if (!afterScheme || afterScheme.startsWith('/')) {
      throw new Error('Enter a valid server hostname or IP address.');
    }
  } else {
    const authority = trimmed.split(/[/?#]/, 1)[0];
    // Reject scheme-like prefixes without "//" (e.g. "javascript:..." or non-numeric ports).
    if (!authority.startsWith('[') && authority.includes(':')) {
      const colonIdx = authority.indexOf(':');
      const portPart = authority.slice(colonIdx + 1);
      if (!/^\d{1,5}$/.test(portPart)) {
        throw new Error('Server URL must use http:// or https:// with a valid host and port.');
      }
    }
  }

  const candidate = hasExplicitScheme ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Enter a valid server host or URL (for example, 192.168.1.10:8080).');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Server URL must not include credentials.');
  }
  if (!isValidHostname(parsed.hostname)) {
    throw new Error('Enter a valid server hostname or IP address.');
  }

  const authorityWithoutScheme = candidate.slice(candidate.indexOf('://') + 3).split(/[/?#]/, 1)[0];
  const hasExplicitPort = authorityWithoutScheme.startsWith('[')
    ? /\]:\d+$/.test(authorityWithoutScheme)
    : /:\d+$/.test(authorityWithoutScheme);

  if (!hasExplicitScheme && !hasExplicitPort) {
    parsed.port = DEFAULT_PORT;
  }

  return parsed.origin;
}

export function deriveWsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  const wsBase = normalized.startsWith('https://')
    ? `wss://${normalized.slice('https://'.length)}`
    : `ws://${normalized.slice('http://'.length)}`;
  return `${wsBase}/ws`;
}

export async function loadServerBaseUrl(): Promise<string> {
  try {
    const stored = await AsyncStorage.getItem(SERVER_BASE_URL_KEY);
    if (stored) {
      return normalizeBaseUrl(stored);
    }
  } catch {
    return getDefaultServerBaseUrl();
  }
  return getDefaultServerBaseUrl();
}

export async function saveServerBaseUrl(rawUrl: string): Promise<string> {
  const normalized = normalizeBaseUrl(rawUrl);
  await AsyncStorage.setItem(SERVER_BASE_URL_KEY, normalized);
  return normalized;
}

export async function resetServerBaseUrl(): Promise<string> {
  await AsyncStorage.removeItem(SERVER_BASE_URL_KEY);
  return getDefaultServerBaseUrl();
}
