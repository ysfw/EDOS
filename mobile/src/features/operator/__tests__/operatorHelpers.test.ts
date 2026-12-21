/// <reference types="jest" />

import type { OperatorMission } from '../../../core/state/operatorStore';
import {
  ALEXANDRIA_DEMO_PRESETS,
  buildResolutionNotice,
  formatCoordPair,
  formatDistanceMeters,
  formatOperatorTimestamp,
  getDutyStatusDisplay,
  getNextMissionAction,
  validateManualCoords,
} from '../operatorHelpers';

describe('operatorHelpers', () => {
  describe('ALEXANDRIA_DEMO_PRESETS', () => {
    it('provides 3 valid staging coordinates inside central Alexandria', () => {
      expect(ALEXANDRIA_DEMO_PRESETS).toHaveLength(3);
      for (const preset of ALEXANDRIA_DEMO_PRESETS) {
        expect(preset.lat).toBeGreaterThanOrEqual(30.9);
        expect(preset.lat).toBeLessThanOrEqual(31.4);
        expect(preset.lon).toBeGreaterThanOrEqual(29.5);
        expect(preset.lon).toBeLessThanOrEqual(30.3);
      }
    });
  });

  describe('validateManualCoords', () => {
    it('accepts valid Alexandria coordinates and trims surrounding whitespace', () => {
      expect(validateManualCoords(' 31.2156 ', '  29.9553  ')).toEqual({
        valid: true,
        coords: { lat: 31.2156, lon: 29.9553 },
      });
      expect(validateManualCoords('-90', '180')).toEqual({
        valid: true,
        coords: { lat: -90, lon: 180 },
      });
    });

    it('rejects empty strings, NaN/garbage strings, and out-of-range coordinates', () => {
      expect(validateManualCoords('', '29.9553').valid).toBe(false);
      expect(validateManualCoords('31.2156', '   ').valid).toBe(false);
      expect(validateManualCoords('abc', '29.9553').valid).toBe(false);
      expect(validateManualCoords('31.2abc', '29.9553').valid).toBe(false);
      expect(validateManualCoords('90.1', '29.9553').valid).toBe(false);
      expect(validateManualCoords('-90.1', '29.9553').valid).toBe(false);
      expect(validateManualCoords('31.2156', '180.1').valid).toBe(false);
      expect(validateManualCoords('31.2156', '-180.1').valid).toBe(false);
    });
  });

  describe('formatDistanceMeters', () => {
    it('handles null/invalid, sub-km meters, and >= 1000m kilometers', () => {
      expect(formatDistanceMeters(null)).toBe('Distance unavailable');
      expect(formatDistanceMeters(-10)).toBe('Distance unavailable');
      expect(formatDistanceMeters(Number.NaN)).toBe('Distance unavailable');
      expect(formatDistanceMeters(420.4)).toBe('420 m');
      expect(formatDistanceMeters(999.4)).toBe('999 m');
      expect(formatDistanceMeters(1000)).toBe('1.00 km');
      expect(formatDistanceMeters(1352.8)).toBe('1.35 km');
    });
  });

  describe('getDutyStatusDisplay', () => {
    it('returns exact label and theme hex color for all 3 duty states', () => {
      expect(getDutyStatusDisplay('AVAILABLE')).toEqual({ label: 'Available', color: '#16a34a' });
      expect(getDutyStatusDisplay('ON_MISSION')).toEqual({ label: 'On Mission', color: '#0284c7' });
      expect(getDutyStatusDisplay('OFF_DUTY')).toEqual({ label: 'Off Duty', color: '#94a3b8' });
    });
  });

  describe('getNextMissionAction', () => {
    it('maps ASSIGNED to arrive and ARRIVED to resolve', () => {
      expect(getNextMissionAction('ASSIGNED')).toEqual({
        action: 'arrive',
        label: 'Mark Arrived',
        busyLabel: 'Marking arrived...',
      });
      expect(getNextMissionAction('ARRIVED')).toEqual({
        action: 'resolve',
        label: 'Mark Resolved',
        busyLabel: 'Resolving...',
      });
    });
  });

  describe('buildResolutionNotice', () => {
    it('distinguishes returning to Available vs immediate chained dispatch', () => {
      expect(buildResolutionNotice(101, null)).toContain('Incident #101 resolved');
      expect(buildResolutionNotice(101, null)).toContain('Available');

      const nextMission: OperatorMission = {
        assignmentId: 56,
        incidentId: 102,
        operatorId: 12,
        status: 'ASSIGNED',
        assignedAt: '2026-12-20T10:15:00Z',
        arrivedAt: null,
        severity: 5,
        description: 'Structure fire',
        lat: 31.22,
        lon: 29.95,
        dispatchDistanceM: 210,
      };
      const chainedNotice = buildResolutionNotice(101, nextMission);
      expect(chainedNotice).toContain('Incident #101 resolved');
      expect(chainedNotice).toContain('Incident #102');
    });
  });

  describe('formatOperatorTimestamp and formatCoordPair', () => {
    it('formats timestamps and coordinates cleanly with null fallbacks', () => {
      expect(formatOperatorTimestamp(null)).toBe('--');
      expect(formatOperatorTimestamp('bad-ts')).toBe('bad-ts');
      expect(formatOperatorTimestamp('2026-12-20T10:05:09.000Z')).toMatch(/^\d{2}:\d{2}:\d{2}$/);

      expect(formatCoordPair(null, 29.95)).toBe('No fix yet');
      expect(formatCoordPair(31.2156, 29.9553)).toBe('31.21560, 29.95530');
    });
  });
});
