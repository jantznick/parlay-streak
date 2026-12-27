import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateParlay, replayStreak, type StreakEvent } from '../src/services/streakRules';
import { validateParlayNotLocked } from '../src/utils/parlayValidation';

let next = 0;
const at = (hour: number, change: StreakEvent['change'], pickedAt = 0): StreakEvent => ({
  id: String(next++),
  time: new Date(hour * 3600_000),
  pickedAt: new Date(pickedAt),
  change,
});
const add = (points: number) => ({ type: 'add' as const, points });
const hour = (h: number) => new Date(h * 3600_000);
/** A parlay whose picks end one hour after another */
const legs = (...outcomes: Array<string | null>) => evaluateParlay(outcomes.map((outcome, i) => ({ outcome, time: hour(i + 1) })));
const reset = { type: 'reset' as const };

test('parlay values follow the published table', () => {
  for (const [count, value] of [[1, 1], [2, 2], [3, 4], [4, 8], [5, 16]]) {
    assert.deepEqual(legs(...Array(count).fill('win')), { status: 'won', value, time: hour(count) });
  }
});

test('one lost leg loses the parlay at once, at the time of the earliest miss', () => {
  assert.equal(legs('win', 'loss', 'win').status, 'lost');
  assert.deepEqual(legs('win', null, 'loss', 'loss'), { status: 'lost', value: 8, time: hour(3) });
  assert.deepEqual(evaluateParlay([{ outcome: 'loss', time: hour(9) }, { outcome: 'loss', time: hour(4) }]), { status: 'lost', value: 2, time: hour(4) });
  assert.equal(legs('win', null).status, 'open');
  assert.equal(legs('void', null).status, 'open');
  assert.equal(legs().status, 'open');
});

test('voided and pushed legs drop out', () => {
  assert.deepEqual(legs('win', 'void', 'win', 'win'), { status: 'won', value: 4, time: hour(4) });
  assert.deepEqual(legs('win', 'push'), { status: 'won', value: 1, time: hour(1) });
  assert.equal(legs('void', 'loss').status, 'lost');
  assert.equal(legs('void', 'push').status, 'void');
});

test('the published timeline: 20, 22, 26, 0, 8', () => {
  const events = [at(15, add(2)), at(17, add(4)), at(20, reset), at(21, add(8))];
  const expected = [22, 26, 0, 8];
  assert.deepEqual(replayStreak(20, events).steps.map((s) => s.after), expected);
  // The order results arrive in makes no difference
  assert.deepEqual(replayStreak(20, [...events].reverse()).steps.map((s) => s.after), expected);
});

test('insurance is paid once, survives a miss and never takes a streak below zero', () => {
  const pay = { type: 'pay' as const, cost: 5 };
  assert.equal(replayStreak(20, [at(1, pay), at(2, { type: 'survive' })]).current, 15);
  assert.equal(replayStreak(20, [at(1, pay), at(2, add(8))]).current, 23);
  assert.equal(replayStreak(2, [at(1, pay)]).current, 0);
});

test('results at the same moment count in the order the picks were made', () => {
  assert.equal(replayStreak(3, [at(1, add(1), 10), at(1, reset, 20)]).current, 0);
  assert.equal(replayStreak(3, [at(1, add(1), 20), at(1, reset, 10)]).current, 1);
});

test('a parlay cannot be changed once one of its games has started', () => {
  const leg = (startTime: number) => ({ bet: { game: { status: 'scheduled', startTime: new Date(startTime) } } });
  const later = Date.now() + 3600_000;
  assert.doesNotThrow(() => validateParlayNotLocked({ lockedAt: null, selections: [leg(later)] }));
  assert.throws(() => validateParlayNotLocked({ lockedAt: null, selections: [leg(later), leg(Date.now() - 1000)] }));
  assert.throws(() => validateParlayNotLocked({ lockedAt: new Date(), selections: [leg(later)] }));
});
