/// <reference types="jest" />

import { ActiveAssignment, Incident, OperatorDuty } from '../api/types';
import { AssignmentPushedData } from '../realtime/wsTypes';
import { createInitialOperatorState, operatorReducer } from '../state/operatorStore';

function makeDuty(overrides?: Partial<OperatorDuty>): OperatorDuty {
  return {
    operatorId: 12,
    dutyStatus: 'AVAILABLE',
    lat: 31.2,
    lon: 29.9,
    updatedAt: '2026-12-20T10:00:00Z',
    ...overrides,
  };
}

function makeAssignmentPush(overrides?: Partial<AssignmentPushedData>): AssignmentPushedData {
  return {
    assignmentId: 10,
    incidentId: 100,
    operatorId: 12,
    status: 'ASSIGNED',
    severity: 4,
    description: 'Collision near Corniche',
    lat: 31.201,
    lon: 29.918,
    assignedAt: '2026-12-20T10:01:00Z',
    arrivedAt: null,
    dispatchDistanceM: 312.5,
    ...overrides,
  };
}

function makeActiveAssignment(overrides?: Partial<ActiveAssignment>): ActiveAssignment {
  return {
    assignmentId: 10,
    incidentId: 100,
    operatorId: 12,
    status: 'ASSIGNED',
    operatorStatus: 'ON_MISSION',
    assignedAt: '2026-12-20T10:01:00Z',
    arrivedAt: null,
    resolvedAt: null,
    ...overrides,
  };
}

function makeIncident(overrides?: Partial<Incident>): Incident {
  return {
    incidentId: 100,
    citizenId: 42,
    lat: 31.201,
    lon: 29.918,
    severity: 4,
    description: 'Collision near Corniche',
    status: 'ASSIGNED',
    createdAt: '2026-12-20T10:00:30Z',
    operatorId: 12,
    assignedAt: '2026-12-20T10:01:00Z',
    arrivedAt: null,
    resolvedAt: null,
    ...overrides,
  };
}

describe('operatorStore', () => {
  it('applies duty_loaded for OFF_DUTY, AVAILABLE, and ON_MISSION without downgrading an active mission', () => {
    let state = createInitialOperatorState();
    state = operatorReducer(
      state,
      { type: 'duty_loaded', duty: makeDuty({ dutyStatus: 'OFF_DUTY', lat: null, lon: null, updatedAt: null }) },
    );
    expect(state.hasSyncedDuty).toBe(true);
    expect(state.dutyStatus).toBe('OFF_DUTY');
    expect(state.lastKnownLat).toBeNull();

    state = operatorReducer(state, { type: 'duty_loaded', duty: makeDuty({ dutyStatus: 'AVAILABLE' }) });
    expect(state.dutyStatus).toBe('AVAILABLE');
    expect(state.lastKnownLat).toBe(31.2);
    expect(state.lastKnownLon).toBe(29.9);

    state = operatorReducer(state, { type: 'duty_loaded', duty: makeDuty({ dutyStatus: 'ON_MISSION' }) });
    expect(state.dutyStatus).toBe('ON_MISSION');

    // Once an active mission is pushed, a late duty_loaded('AVAILABLE') must not downgrade dutyStatus.
    state = operatorReducer(state, { type: 'assignment_pushed', payload: makeAssignmentPush({ assignmentId: 10 }) });
    state = operatorReducer(state, { type: 'duty_loaded', duty: makeDuty({ dutyStatus: 'AVAILABLE' }) });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.assignmentId).toBe(10);
  });

  it('handles duplicate assignment_pushed idempotently, upgrades ASSIGNED -> ARRIVED preserving distance, and blocks ARRIVED -> ASSIGNED downgrade', () => {
    let state = createInitialOperatorState('AVAILABLE');
    const initialPush = makeAssignmentPush({ assignmentId: 10, status: 'ASSIGNED', dispatchDistanceM: 420.5 });

    state = operatorReducer(state, { type: 'assignment_pushed', payload: initialPush });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.status).toBe('ASSIGNED');
    expect(state.activeMission?.dispatchDistanceM).toBe(420.5);

    const dupState = operatorReducer(state, { type: 'assignment_pushed', payload: initialPush });
    expect(dupState.activeMission).toEqual(state.activeMission);

    // Reconnect recovery sends ARRIVED with dispatchDistanceM: null.
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({
        assignmentId: 10,
        status: 'ARRIVED',
        arrivedAt: '2026-12-20T10:05:00Z',
        dispatchDistanceM: null,
      }),
    });
    expect(state.activeMission?.status).toBe('ARRIVED');
    expect(state.activeMission?.arrivedAt).toBe('2026-12-20T10:05:00Z');
    expect(state.activeMission?.dispatchDistanceM).toBe(420.5);

    // Stale ASSIGNED frame for same assignment must not downgrade ARRIVED or clear arrivedAt.
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({
        assignmentId: 10,
        status: 'ASSIGNED',
        arrivedAt: null,
        dispatchDistanceM: null,
      }),
    });
    expect(state.activeMission?.status).toBe('ARRIVED');
    expect(state.activeMission?.arrivedAt).toBe('2026-12-20T10:05:00Z');
    expect(state.activeMission?.dispatchDistanceM).toBe(420.5);
  });

  it('preserves newer mission #11 when chained assignment_pushed(#11) arrives before assignment_resolved(#10)', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, { type: 'assignment_pushed', payload: makeAssignmentPush({ assignmentId: 10, incidentId: 100 }) });
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 11, incidentId: 101, description: 'Gas leak in Ibrahimia' }),
    });
    expect(state.activeMission?.assignmentId).toBe(11);
    expect(state.dutyStatus).toBe('ON_MISSION');

    // Late HTTP 200 for POST /assignments/10/resolve must keep #11 active and stay ON_MISSION.
    state = operatorReducer(state, {
      type: 'assignment_resolved',
      payload: makeActiveAssignment({
        assignmentId: 10,
        incidentId: 100,
        status: 'RESOLVED',
        operatorStatus: 'AVAILABLE',
        arrivedAt: '2026-12-20T10:04:00Z',
        resolvedAt: '2026-12-20T10:09:00Z',
      }),
    });
    expect(state.activeMission?.assignmentId).toBe(11);
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.resolvedAssignmentIds).toContain(10);
  });

  it('ignores delayed replay of resolved #10 and older assignmentId < activeMission.assignmentId', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, { type: 'assignment_pushed', payload: makeAssignmentPush({ assignmentId: 10 }) });
    state = operatorReducer(state, {
      type: 'assignment_resolved',
      payload: makeActiveAssignment({
        assignmentId: 10,
        status: 'RESOLVED',
        operatorStatus: 'AVAILABLE',
        arrivedAt: '2026-12-20T10:04:00Z',
        resolvedAt: '2026-12-20T10:08:00Z',
      }),
    });
    expect(state.activeMission).toBeNull();
    expect(state.dutyStatus).toBe('AVAILABLE');

    // Delayed replay of resolved #10 is ignored.
    const afterReplay = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 10 }),
    });
    expect(afterReplay.activeMission).toBeNull();
    expect(afterReplay.dutyStatus).toBe('AVAILABLE');

    // Accept #12, then verify older #11 is ignored.
    state = operatorReducer(afterReplay, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 12, incidentId: 102 }),
    });
    const afterOlder = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 11, incidentId: 101 }),
    });
    expect(afterOlder.activeMission?.assignmentId).toBe(12);
  });

  it('prevents stale duty_on_succeeded from overwriting ON_MISSION and marks ON_MISSION on duty_off_conflict', () => {
    let state = createInitialOperatorState('OFF_DUTY');
    state = operatorReducer(state, { type: 'assignment_pushed', payload: makeAssignmentPush({ assignmentId: 10 }) });
    state = operatorReducer(state, {
      type: 'duty_on_succeeded',
      duty: makeDuty({ dutyStatus: 'AVAILABLE', lat: 31.22, lon: 29.95 }),
    });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.lastKnownLat).toBe(31.22);

    let availState = createInitialOperatorState('AVAILABLE');
    availState = operatorReducer(availState, { type: 'duty_off_conflict' });
    expect(availState.dutyStatus).toBe('ON_MISSION');
  });

  it('populates missing metadata via assignment_fallback_loaded without downgrading WS state', () => {
    let state = createInitialOperatorState('ON_MISSION');

    // Step 1: fallback assignment arrives without incident metadata.
    state = operatorReducer(state, {
      type: 'assignment_fallback_loaded',
      assignment: makeActiveAssignment({ assignmentId: 10, status: 'ASSIGNED' }),
    });
    expect(state.activeMission?.assignmentId).toBe(10);
    expect(state.activeMission?.lat).toBeNull();
    expect(state.activeMission?.description).toBeNull();

    // Step 2: operator arrives (or WS upgrades to ARRIVED).
    state = operatorReducer(state, {
      type: 'assignment_arrived',
      payload: makeActiveAssignment({
        assignmentId: 10,
        status: 'ARRIVED',
        arrivedAt: '2026-12-20T10:05:00Z',
      }),
    });
    expect(state.activeMission?.status).toBe('ARRIVED');

    // Step 3: follow-up fallback with incident metadata (stale ASSIGNED status) fills metadata without downgrading ARRIVED.
    state = operatorReducer(state, {
      type: 'assignment_fallback_loaded',
      assignment: makeActiveAssignment({ assignmentId: 10, status: 'ASSIGNED', arrivedAt: null }),
      incident: makeIncident({ incidentId: 100, lat: 31.201, lon: 29.918, severity: 4, description: 'Collision near Corniche' }),
    });
    expect(state.activeMission?.status).toBe('ARRIVED');
    expect(state.activeMission?.arrivedAt).toBe('2026-12-20T10:05:00Z');
    expect(state.activeMission?.lat).toBe(31.201);
    expect(state.activeMission?.lon).toBe(29.918);
    expect(state.activeMission?.severity).toBe(4);
    expect(state.activeMission?.description).toBe('Collision near Corniche');
  });

  it('ignores assignment_arrived when assignmentId does not match activeMission', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, { type: 'assignment_pushed', payload: makeAssignmentPush({ assignmentId: 10 }) });

    const next = operatorReducer(state, {
      type: 'assignment_arrived',
      payload: makeActiveAssignment({
        assignmentId: 99,
        status: 'ARRIVED',
        arrivedAt: '2026-12-20T10:05:00Z',
      }),
    });
    expect(next).toBe(state);
    expect(next.activeMission?.status).toBe('ASSIGNED');
    expect(next.activeMission?.arrivedAt).toBeNull();
  });

  it('clears deadlocked mission when duty_loaded matches missionIdAtRequestStart and blocks replay', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 10 }),
    });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.assignmentId).toBe(10);

    // Authoritative sync started while holding #10 returns AVAILABLE -> clears #10 and records it resolved.
    state = operatorReducer(state, {
      type: 'duty_loaded',
      duty: makeDuty({ dutyStatus: 'AVAILABLE' }),
      missionIdAtRequestStart: 10,
    });
    expect(state.dutyStatus).toBe('AVAILABLE');
    expect(state.activeMission).toBeNull();
    expect(state.resolvedAssignmentIds).toContain(10);

    // Delayed WS replay for #10 must be ignored.
    const afterReplay = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 10 }),
    });
    expect(afterReplay.activeMission).toBeNull();
    expect(afterReplay.dutyStatus).toBe('AVAILABLE');
  });

  it('does not clear a newer chained mission when duty_loaded carries an older or null missionIdAtRequestStart', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({ assignmentId: 11, incidentId: 101 }),
    });

    // Request started while holding #10 (or null) before #11 was pushed -> must keep #11 active.
    state = operatorReducer(state, {
      type: 'duty_loaded',
      duty: makeDuty({ dutyStatus: 'AVAILABLE' }),
      missionIdAtRequestStart: 10,
    });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.assignmentId).toBe(11);

    state = operatorReducer(state, {
      type: 'duty_loaded',
      duty: makeDuty({ dutyStatus: 'AVAILABLE' }),
      missionIdAtRequestStart: null,
    });
    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.assignmentId).toBe(11);
  });

  it('upgrades same-ID ASSIGNED -> ARRIVED via assignment_fallback_loaded while preserving dispatchDistanceM', () => {
    let state = createInitialOperatorState('AVAILABLE');
    state = operatorReducer(state, {
      type: 'assignment_pushed',
      payload: makeAssignmentPush({
        assignmentId: 10,
        status: 'ASSIGNED',
        arrivedAt: null,
        dispatchDistanceM: 312.5,
      }),
    });

    state = operatorReducer(state, {
      type: 'assignment_fallback_loaded',
      assignment: makeActiveAssignment({
        assignmentId: 10,
        status: 'ARRIVED',
        arrivedAt: '2026-12-20T10:05:00Z',
      }),
    });

    expect(state.dutyStatus).toBe('ON_MISSION');
    expect(state.activeMission?.status).toBe('ARRIVED');
    expect(state.activeMission?.arrivedAt).toBe('2026-12-20T10:05:00Z');
    expect(state.activeMission?.dispatchDistanceM).toBe(312.5);
    expect(state.activeMission?.description).toBe('Collision near Corniche');
  });
});
