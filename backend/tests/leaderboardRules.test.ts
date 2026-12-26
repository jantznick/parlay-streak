import test from 'node:test';
import assert from 'node:assert/strict';
import { longestFromZero, periodStart, rankPlayers, streakGrowth } from '../src/services/leaderboardRules';
import type { StreakEvent } from '../src/services/streakRules';

const events = (...changes: Array<number | 'loss' | 'insured loss'>): StreakEvent[] =>
  changes.map((change, i) => ({
    id: String(i),
    time: new Date(i),
    pickedAt: new Date(i),
    change:
      change === 'loss' ? { type: 'reset' }
      : change === 'insured loss' ? { type: 'survive' }
      : change < 0 ? { type: 'pay', cost: -change }
      : { type: 'add', points: change },
  }));

test('ties share a rank, the next one skips, and players without points are left out', () => {
  const players = [['cy', 4], ['al', 9], ['bo', 4], ['di', 0], ['ed', 2]].map(([username, value]) => ({
    username: username as string,
    value: value as number,
  }));
  assert.deepEqual(rankPlayers(players).map((p) => [p.rank, p.username]), [[1, 'al'], [2, 'bo'], [2, 'cy'], [4, 'ed']]);
  assert.deepEqual(rankPlayers([]), []);
});

test('hot hand is what the streak now has gained; after a loss it counts from 0', () => {
  assert.equal(streakGrowth(20, events(2, 4)), 6);
  assert.equal(streakGrowth(20, events(4, 'loss', 8)), 8);
  assert.equal(streakGrowth(20, events(8, 'loss')), 0);
});

test('hot hand: insurance costs growth, and an insured loss does not start it over', () => {
  assert.equal(streakGrowth(20, events(-5, 8)), 3);
  assert.equal(streakGrowth(20, events(-5, 'insured loss')), -5);
  assert.equal(streakGrowth(20, events(-5, 'insured loss', 16)), 11);
});

test('competitions start everyone from 0 and keep the best streak of the period', () => {
  assert.equal(longestFromZero(events(2, 4, 'loss', 1)), 6);
  assert.equal(longestFromZero(events(-5, 8)), 8);
  assert.equal(longestFromZero(events('loss')), 0);
});

test('the month starts on the 1st at midnight US Eastern', () => {
  const start = (now: string) => periodStart('monthly', new Date(now)).toISOString();
  assert.equal(start('2026-12-26T18:00:00Z'), '2026-12-01T05:00:00.000Z');
  assert.equal(start('2026-07-15T12:00:00Z'), '2026-07-01T04:00:00.000Z');
  // Still the evening of the last day there, then the first moment of the new month
  assert.equal(start('2027-01-01T04:59:59Z'), '2026-12-01T05:00:00.000Z');
  assert.equal(start('2027-01-01T05:00:00Z'), '2027-01-01T05:00:00.000Z');
  // The clocks changed during the month
  assert.equal(start('2026-11-20T12:00:00Z'), '2026-11-01T04:00:00.000Z');
  assert.equal(start('2026-03-20T12:00:00Z'), '2026-03-01T05:00:00.000Z');
});

test('the week starts on Monday at midnight US Eastern', () => {
  const start = (now: string) => periodStart('weekly', new Date(now)).toISOString();
  assert.equal(start('2026-12-26T18:00:00Z'), '2026-12-21T05:00:00.000Z'); // a Saturday
  assert.equal(start('2026-12-28T04:59:59Z'), '2026-12-21T05:00:00.000Z'); // still Sunday there
  assert.equal(start('2026-12-28T05:00:00Z'), '2026-12-28T05:00:00.000Z');
  assert.equal(start('2027-01-01T12:00:00Z'), '2026-12-28T05:00:00.000Z'); // across the new year
  assert.equal(start('2026-03-08T18:00:00Z'), '2026-03-02T05:00:00.000Z'); // the day the clocks change
});
