/// <reference types="jest" />

import { Incident } from '../api/types';
import { IncidentUpdatedData } from '../realtime/wsTypes';
import {
  citizenReducer,
  createInitialCitizenState,
  INCIDENT_STATUS_RANK,
  selectOrderedIncidents,
} from '../state/citizenStore';

function makeIncident(overrides?: Partial<Incident>): Incident {
  return {
    incidentId: 101,
    citizenId: 42,
    lat: 31.2001,
    lon: 29.9187,
    severity: 4,
    description: 'Multi-vehicle collision near Corniche',
    status: 'PENDING',
    createdAt: '2026-12-20T10:00:00.000Z',
    operatorId: null,
    assignedAt: null,
    arrivedAt: null,
    resolvedAt: null,
    ...overrides,
  };
}

function makeIncidentUpdate(overrides?: Partial<IncidentUpdatedData>): IncidentUpdatedData {
  return {
    incidentId: 101,
    citizenId: 42,
    status: 'ASSIGNED',
    operatorId: 12,
    assignedAt: '2026-12-20T10:00:05.000Z',
    arrivedAt: null,
    resolvedAt: null,
    lat: 31.2001,
    lon: 29.9187,
    severity: 4,
    ...overrides,
  };
}

describe('citizenStore', () => {
  it('enforces strict monotonic incident status progression PENDING < ASSIGNED < ARRIVED < RESOLVED', () => {
    expect(INCIDENT_STATUS_RANK.PENDING).toBeLessThan(INCIDENT_STATUS_RANK.ASSIGNED);
    expect(INCIDENT_STATUS_RANK.ASSIGNED).toBeLessThan(INCIDENT_STATUS_RANK.ARRIVED);
    expect(INCIDENT_STATUS_RANK.ARRIVED).toBeLessThan(INCIDENT_STATUS_RANK.RESOLVED);

    let state = createInitialCitizenState();
    state = citizenReducer(state, { type: 'incident_created', incident: makeIncident({ status: 'PENDING' }) });
    state = citizenReducer(state, { type: 'incident_updated', payload: makeIncidentUpdate({ status: 'ASSIGNED' }) });
    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({ status: 'ARRIVED', arrivedAt: '2026-12-20T10:04:00.000Z' }),
    });
    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({
        status: 'RESOLVED',
        arrivedAt: '2026-12-20T10:04:00.000Z',
        resolvedAt: '2026-12-20T10:12:00.000Z',
      }),
    });

    // Late out-of-order ASSIGNED update must not downgrade RESOLVED or clear arrivedAt/resolvedAt.
    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({ status: 'ASSIGNED', arrivedAt: null, resolvedAt: null }),
    });

    expect(state.byId[101].status).toBe('RESOLVED');
    expect(state.byId[101].arrivedAt).toBe('2026-12-20T10:04:00.000Z');
    expect(state.byId[101].resolvedAt).toBe('2026-12-20T10:12:00.000Z');
  });

  it('prevents a slower snapshot_loaded(PENDING) from downgrading an already-pushed ASSIGNED incident and preserves unreturned entries', () => {
    let state = createInitialCitizenState();
    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({ incidentId: 200, status: 'ASSIGNED' }),
    });
    state = citizenReducer(state, {
      type: 'incident_created',
      incident: makeIncident({ incidentId: 201, description: 'Brand new report', createdAt: '2026-12-20T10:05:00.000Z' }),
    });

    state = citizenReducer(state, {
      type: 'snapshot_loaded',
      incidents: [
        makeIncident({
          incidentId: 200,
          status: 'PENDING',
          description: 'Structure fire',
          createdAt: '2026-12-20T10:00:00.000Z',
        }),
      ],
    });

    expect(state.hasSyncedSnapshot).toBe(true);
    expect(state.byId[200].status).toBe('ASSIGNED');
    expect(state.byId[200].operatorId).toBe(12);
    expect(state.byId[200].description).toBe('Structure fire');
    expect(state.byId[200].createdAt).toBe('2026-12-20T10:00:00.000Z');
    expect(state.byId[201].description).toBe('Brand new report');
  });

  it('preserves existing non-null description and createdAt across live incident_updated frames', () => {
    let state = createInitialCitizenState();
    state = citizenReducer(state, {
      type: 'incident_created',
      incident: makeIncident({
        incidentId: 101,
        description: 'Gas leak in Smouha',
        createdAt: '2026-12-20T10:00:00.000Z',
      }),
    });

    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({
        incidentId: 101,
        status: 'ARRIVED',
        arrivedAt: '2026-12-20T10:06:00.000Z',
      }),
    });

    expect(state.byId[101].status).toBe('ARRIVED');
    expect(state.byId[101].description).toBe('Gas leak in Smouha');
    expect(state.byId[101].createdAt).toBe('2026-12-20T10:00:00.000Z');
  });

  it('creates a partial record when incident_updated arrives before REST and backfills metadata on incident_created', () => {
    let state = createInitialCitizenState();

    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({
        incidentId: 305,
        status: 'ASSIGNED',
        operatorId: 19,
        assignedAt: '2026-12-20T10:01:02.000Z',
      }),
    });
    expect(state.byId[305].description).toBeNull();
    expect(state.byId[305].createdAt).toBeNull();
    expect(state.byId[305].status).toBe('ASSIGNED');

    state = citizenReducer(state, {
      type: 'incident_created',
      incident: makeIncident({
        incidentId: 305,
        status: 'PENDING',
        description: 'Cardiac arrest near Sidi Gaber',
        createdAt: '2026-12-20T10:01:00.000Z',
      }),
    });
    expect(state.byId[305].status).toBe('ASSIGNED');
    expect(state.byId[305].operatorId).toBe(19);
    expect(state.byId[305].assignedAt).toBe('2026-12-20T10:01:02.000Z');
    expect(state.byId[305].description).toBe('Cardiac arrest near Sidi Gaber');
    expect(state.byId[305].createdAt).toBe('2026-12-20T10:01:00.000Z');
  });

  it('sorts orderedIds newest-first with deterministic incidentId descending tie-breaking', () => {
    let state = createInitialCitizenState();
    state = citizenReducer(state, {
      type: 'snapshot_loaded',
      incidents: [
        makeIncident({ incidentId: 10, createdAt: '2026-12-20T09:00:00.000Z' }),
        makeIncident({ incidentId: 12, createdAt: '2026-12-20T10:00:00.000Z' }),
        makeIncident({ incidentId: 15, createdAt: '2026-12-20T10:00:00.000Z' }),
        makeIncident({ incidentId: 11, createdAt: '2026-12-20T11:00:00.000Z' }),
      ],
    });

    expect(state.orderedIds).toEqual([11, 15, 12, 10]);
    expect(selectOrderedIncidents(state).map((item) => item.incidentId)).toEqual([11, 15, 12, 10]);

    // Partial WS record without createdAt falls back to incidentId descending.
    state = citizenReducer(state, {
      type: 'incident_updated',
      payload: makeIncidentUpdate({ incidentId: 20, status: 'ASSIGNED' }),
    });
    expect(state.orderedIds[0]).toBe(20);
  });
});
