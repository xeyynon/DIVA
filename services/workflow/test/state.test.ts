import type { BatchStatus, Role } from '@diva/contracts';
import { describe, expect, it } from 'vitest';
import { decide, type Actor, type BatchState } from '../src/domain/state';

const district = (sub: string, name = 'North'): Actor => ({ sub, role: 'DISTRICT_OFFICER', district: name });
const state: Actor = { sub: 'state.1', role: 'STATE_OFFICER' };
const batch = (status: BatchStatus, voterIds: string[] = []): BatchState => ({ status, district: 'North', voterIds });
const approve = { action: 'approve' } as const;

describe('decide: district approval needs two distinct officers', () => {
  it('records the first vote without advancing', () => {
    expect(decide(batch('SUBMITTED'), district('officer.north.1'), approve)).toEqual({
      ok: true,
      stage: 'DISTRICT',
      status: 'SUBMITTED',
      approverIds: ['officer.north.1'],
      emit: null,
    });
  });

  it('advances on the second distinct officer', () => {
    expect(decide(batch('SUBMITTED', ['officer.north.1']), district('officer.north.2'), approve)).toEqual({
      ok: true,
      stage: 'DISTRICT',
      status: 'DISTRICT_APPROVED',
      approverIds: ['officer.north.1', 'officer.north.2'],
      emit: 'BatchDistrictApproved',
    });
  });

  // State-machine half only, one vote after another. The simultaneous votes and the row lock are still to be tested.
  it('scenario-3 (state machine): three officers voting in turn advance the batch exactly once', () => {
    let current = batch('SUBMITTED');
    const outcomes = ['officer.north.1', 'officer.north.2', 'officer.north.3'].map((id) => {
      const result = decide(current, district(id), approve);
      if (!result.ok) return result.code;
      // The stage's votes stop counting once the batch moves to the next stage.
      const voterIds = result.status === current.status ? result.approverIds : [];
      current = batch(result.status, voterIds);
      return result.emit;
    });
    expect(outcomes).toEqual([null, 'BatchDistrictApproved', 'CONFLICT']);
    expect(current.status).toBe('DISTRICT_APPROVED');
  });

  it('refuses a second vote by the same officer with CONFLICT', () => {
    expect(decide(batch('SUBMITTED', ['officer.north.1']), district('officer.north.1'), approve)).toMatchObject({
      ok: false,
      code: 'CONFLICT',
    });
  });

  it('does not let an officer who approved reject the same submission', () => {
    const result = decide(batch('SUBMITTED', ['officer.north.1']), district('officer.north.1'), {
      action: 'reject',
      reason: 'changed my mind',
    });
    expect(result).toMatchObject({ ok: false, code: 'CONFLICT' });
  });

  it('tells a third officer who arrives late CONFLICT, not FORBIDDEN', () => {
    expect(decide(batch('DISTRICT_APPROVED'), district('officer.north.3'), approve)).toMatchObject({
      ok: false,
      code: 'CONFLICT',
    });
  });
});

describe('decide: state approval', () => {
  it('approves a district-approved batch with one state officer', () => {
    expect(decide(batch('DISTRICT_APPROVED'), state, approve)).toEqual({
      ok: true,
      stage: 'STATE',
      status: 'STATE_APPROVED',
      approverIds: ['state.1'],
      emit: 'BatchApproved',
    });
  });

  it('is FORBIDDEN before the district has approved', () => {
    expect(decide(batch('SUBMITTED', ['officer.north.1']), state, approve)).toMatchObject({
      ok: false,
      code: 'FORBIDDEN',
    });
  });
});

describe('decide: who may act', () => {
  it.each<Role>(['CENTRE', 'QUALITY_REVIEWER'])('refuses role %s', (role) => {
    for (const status of ['SUBMITTED', 'DISTRICT_APPROVED'] as const) {
      expect(decide(batch(status), { sub: 'x', role, district: 'North' }, approve)).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
      });
    }
  });

  it.each<BatchStatus>(['SUBMITTED', 'DISTRICT_APPROVED', 'STATE_APPROVED', 'REJECTED'])(
    'refuses another district officer as FORBIDDEN whatever the status (%s)',
    (status) => {
      expect(decide(batch(status), district('officer.south.1', 'South'), approve)).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
      });
    },
  );

  it('refuses a district officer with no district', () => {
    expect(decide(batch('SUBMITTED'), { sub: 'x', role: 'DISTRICT_OFFICER' }, approve)).toMatchObject({
      ok: false,
      code: 'FORBIDDEN',
    });
  });
});

describe('decide: closed batches', () => {
  it.each<BatchStatus>(['DRAFT', 'RETURNED', 'REJECTED', 'STATE_APPROVED'])(
    'answers CONFLICT to both stages when the status is %s',
    (status) => {
      for (const actor of [district('officer.north.1'), state]) {
        expect(decide(batch(status), actor, approve)).toMatchObject({ ok: false, code: 'CONFLICT' });
      }
    },
  );
});

describe('decide: return and reject', () => {
  it.each([
    ['return', 'RETURNED', 'BatchReturned'],
    ['reject', 'REJECTED', 'BatchRejected'],
  ] as const)('one officer can %s at either stage, with a reason', (action, status, emit) => {
    const body = { action, reason: '  marks do not match the register ' };
    const reason = 'marks do not match the register';
    expect(decide(batch('SUBMITTED', ['officer.north.1']), district('officer.north.2'), body)).toEqual({
      ok: true,
      stage: 'DISTRICT',
      status,
      approverIds: [],
      emit,
      reason,
    });
    expect(decide(batch('DISTRICT_APPROVED'), state, body)).toMatchObject({ ok: true, stage: 'STATE', status, emit, reason });
  });

  it.each([undefined, '', '   ', ' no '])('requires a reason (got %j)', (reason) => {
    for (const action of ['return', 'reject'] as const) {
      expect(decide(batch('SUBMITTED'), district('officer.north.1'), { action, reason })).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
      });
    }
  });
});
