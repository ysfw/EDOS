export const colors = {
  bg: '#f8fafc',
  surface: '#ffffff',
  surfaceMuted: '#f1f5f9',
  border: '#e2e8f0',
  borderStrong: '#cbd5e1',
  ink: '#0f172a',
  inkSecondary: '#334155',
  inkMuted: '#64748b',
  accent: '#0f172a',
  accentHover: '#1e293b',
  onAccent: '#ffffff',
  dangerBg: '#fef2f2',
  dangerBorder: '#fecaca',
  dangerInk: '#b91c1c',
} as const;

export const incidentStatusColors = {
  PENDING: '#dc2626',
  ASSIGNED: '#d97706',
  ARRIVED: '#2563eb',
  RESOLVED: '#64748b',
} as const;

export const operatorStatusColors = {
  AVAILABLE: '#16a34a',
  ON_MISSION: '#0284c7',
  OFF_DUTY: '#94a3b8',
} as const;

export const radii = {
  card: 12,
  input: 8,
  button: 8,
  chip: 6,
  pill: 999,
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const theme = {
  colors,
  incidentStatusColors,
  operatorStatusColors,
  radii,
  spacing,
} as const;
