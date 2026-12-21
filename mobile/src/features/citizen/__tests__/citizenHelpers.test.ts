/// <reference types="jest" />

import type { CitizenIncident } from '../../../core/state/citizenStore';
import {
  filterCitizenIncidents,
  formatAccuracy,
  formatCoord,
  formatIncidentTimestamp,
  getIncidentStatusLabel,
  isWithinAlexandria,
  validateIncidentForm,
} from '../citizenHelpers';

function makeCitizenIncident(overrides?: Partial<CitizenIncident>): CitizenIncident {
  return {
    incidentId: 1,
    citizenId: 42,
    lat: 31.2156,
    lon: 29.9553,
    severity: 3,
    description: 'Road hazard',
    status: 'PENDING',
    createdAt: '2026-12-20T10:00:00.000Z',
    operatorId: null,
    assignedAt: null,
    arrivedAt: null,
    resolvedAt: null,
    ...overrides,
  };
}

describe('citizenHelpers', () => {
  describe('isWithinAlexandria', () => {
    it('returns true inside Alexandria and false for Mountain View, null island, or NaN', () => {
      expect(isWithinAlexandria(31.2156, 29.9553)).toBe(true);
      expect(isWithinAlexandria(30.9, 29.5)).toBe(true);
      expect(isWithinAlexandria(31.4, 30.3)).toBe(true);
      expect(isWithinAlexandria(37.422, -122.084)).toBe(false);
      expect(isWithinAlexandria(0, 0)).toBe(false);
      expect(isWithinAlexandria(Number.NaN, 29.95)).toBe(false);
    });
  });

  describe('validateIncidentForm', () => {
    it('returns valid trimmed payload for good inputs', () => {
      const result = validateIncidentForm({
        lat: 31.2001,
        lon: 29.9187,
        severity: 4,
        description: '  Multi-vehicle collision on Corniche  ',
      });
      expect(result).toEqual({
        valid: true,
        errors: {},
        payload: {
          lat: 31.2001,
          lon: 29.9187,
          severity: 4,
          description: 'Multi-vehicle collision on Corniche',
        },
      });
    });

    it('rejects empty, whitespace-only, and >500 character descriptions', () => {
      expect(
        validateIncidentForm({ lat: 31.2, lon: 29.9, severity: 3, description: '' }).valid,
      ).toBe(false);
      expect(
        validateIncidentForm({ lat: 31.2, lon: 29.9, severity: 3, description: '   \n\t  ' }).errors
          .description,
      ).toBeDefined();
      expect(
        validateIncidentForm({
          lat: 31.2,
          lon: 29.9,
          severity: 3,
          description: 'a'.repeat(501),
        }).errors.description,
      ).toBeDefined();
      expect(
        validateIncidentForm({
          lat: 31.2,
          lon: 29.9,
          severity: 3,
          description: 'a'.repeat(500),
        }).valid,
      ).toBe(true);
    });

    it('rejects non-integer or out-of-range severities', () => {
      for (const badSeverity of [0, 6, -1, 2.5, Number.NaN]) {
        const res = validateIncidentForm({
          lat: 31.2,
          lon: 29.9,
          severity: badSeverity,
          description: 'Fire reported',
        });
        expect(res.valid).toBe(false);
        expect(res.errors.severity).toBeDefined();
      }
    });

    it('rejects invalid lat/lon bounds, null, and NaN', () => {
      for (const coords of [
        { lat: -91, lon: 29.9 },
        { lat: 91, lon: 29.9 },
        { lat: 31.2, lon: -181 },
        { lat: 31.2, lon: 181 },
        { lat: Number.NaN, lon: 29.9 },
        { lat: 31.2, lon: Number.POSITIVE_INFINITY },
        { lat: null, lon: 29.9 },
      ]) {
        const res = validateIncidentForm({
          lat: coords.lat,
          lon: coords.lon,
          severity: 3,
          description: 'Emergency',
        });
        expect(res.valid).toBe(false);
        expect(res.errors.location).toBeDefined();
      }
    });
  });

  describe('filterCitizenIncidents', () => {
    const items: CitizenIncident[] = [
      makeCitizenIncident({ incidentId: 1, status: 'PENDING' }),
      makeCitizenIncident({ incidentId: 2, status: 'ASSIGNED' }),
      makeCitizenIncident({ incidentId: 3, status: 'ARRIVED' }),
      makeCitizenIncident({ incidentId: 4, status: 'RESOLVED' }),
    ];

    it('filters active, resolved, and all tabs correctly', () => {
      expect(filterCitizenIncidents(items, 'active').map((i) => i.incidentId)).toEqual([1, 2, 3]);
      expect(filterCitizenIncidents(items, 'resolved').map((i) => i.incidentId)).toEqual([4]);
      expect(filterCitizenIncidents(items, 'all').map((i) => i.incidentId)).toEqual([1, 2, 3, 4]);
    });
  });

  describe('formatters and labels', () => {
    it('formats timestamps, null fallback, and invalid raw fallback', () => {
      expect(formatIncidentTimestamp(null)).toBe('Pending timestamp...');
      expect(formatIncidentTimestamp('   ')).toBe('Pending timestamp...');
      expect(formatIncidentTimestamp('not-a-date')).toBe('not-a-date');
      const formatted = formatIncidentTimestamp('2026-12-20T10:05:00.000Z');
      expect(formatted).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2}$/);
    });

    it('formats coordinates to 5 decimals and accuracy in rounded meters', () => {
      expect(formatCoord(31.2156123)).toBe('31.21561');
      expect(formatCoord(29.9)).toBe('29.90000');
      expect(formatCoord(Number.NaN)).toBe('—');

      expect(formatAccuracy(18.4)).toBe('±18m');
      expect(formatAccuracy(18.6)).toBe('±19m');
      expect(formatAccuracy(null)).toBeNull();
      expect(formatAccuracy(-5)).toBeNull();
      expect(formatAccuracy(Number.NaN)).toBeNull();
    });

    it('returns readable status labels', () => {
      expect(getIncidentStatusLabel('PENDING')).toBe('Pending');
      expect(getIncidentStatusLabel('ASSIGNED')).toBe('Assigned');
      expect(getIncidentStatusLabel('ARRIVED')).toBe('Arrived');
      expect(getIncidentStatusLabel('RESOLVED')).toBe('Resolved');
    });
  });
});
