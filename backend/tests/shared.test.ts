import test from 'node:test';
import assert from 'node:assert/strict';
import { hasGameStarted } from '@shared/utils/game';
import { getBetSideLabels } from '@shared/utils/betSides';

test('a game has started at its start time, whatever its saved status says', () => {
  const startTime = '2026-12-27T18:00:00Z';
  const at = (time: string) => hasGameStarted({ status: 'scheduled', startTime }, new Date(time));
  assert.equal(at('2026-12-27T17:59:59Z'), false);
  assert.equal(at('2026-12-27T18:00:00Z'), true);
  assert.equal(hasGameStarted({ status: 'in_progress', startTime }, new Date('2026-12-27T17:00:00Z')), true);
});

test('both sides of a head start show their number', () => {
  const side = (subject_id: string) => ({ subject_type: 'TEAM', subject_id, subject_name: subject_id });
  const game = { homeTeam: 'Home', awayTeam: 'Away' };
  const labels = (direction: string) => {
    const config = { participant_1: side('A'), participant_2: side('B'), spread: { direction, value: 6.5 } };
    const { side1, side2 } = getBetSideLabels({ betType: 'COMPARISON', config }, game);
    return [side1.label, side2.label];
  };
  assert.deepEqual(labels('-'), ['A by 7 or more', 'B win or stay within 6']);
  assert.deepEqual(labels('+'), ['A +6.5', 'B -6.5']);
});

test('the sides say what is counted, in the same words as the question', () => {
  const game = { homeTeam: 'Home', awayTeam: 'Away' };
  const labels = (betType: string, config: any) => {
    const { side1, side2 } = getBetSideLabels({ betType, config }, game);
    return [side1.label, side2.label];
  };
  assert.deepEqual(labels('THRESHOLD', { threshold: 24.5 }), ['25 or more', '24 or fewer']);
  assert.deepEqual(labels('THRESHOLD', { threshold: 24 }), ['More than 24', 'Fewer than 24']);
  const side = (subject_name: string, metric: string, time_period = 'FULL_GAME') => ({ subject_type: 'PLAYER', subject_id: subject_name, subject_name, metric, time_period });
  const config = (direction: string, value: number) => ({
    participant_1: side('Ann', 'rebounds'), participant_2: side('Bea', 'three_pointers_made', 'Q1'), spread: { direction, value },
  });
  assert.deepEqual(labels('COMPARISON', config('-', 0.5)), ['Ann: rebounds', 'Bea: 1st quarter threes']);
  assert.deepEqual(labels('COMPARISON', config('-', 2.5)), ['Ann: rebounds', 'Bea: 1st quarter threes (starts 2 up)']);
  assert.deepEqual(labels('COMPARISON', config('+', 1.5)), ['Ann: rebounds (starts 1 up)', 'Bea: 1st quarter threes']);
});
