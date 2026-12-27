/** Every pick is a prop: never one team's score against the other's. A new league is checked by itself. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isScoreAgainstScore, SCORE_METRICS } from '@shared/utils/betSides';
import { getSportConfig } from '../src/services/betResolution.service';
import { BETS_PER_GAME, makeBets, RecentForm, type LeagueRules } from '../src/services/dailyBets/betRules';
import { LEAGUES } from '../src/services/dailyBets/dailyBets.service';
import type { FinishedGame } from '../src/services/sportsData';

const TEAMS = ['1', '2', '3', '4'];
const rosterOf = (team: string) => Array.from({ length: 8 }, (_, i) => ({ id: `${team}-${i}`, name: `Player ${team}${i}`, available: true }));

/** Made-up results with every number the league's rules ask for, all about as large, so that every kind comes by */
function results(rules: LeagueRules): FinishedGame[] {
  let seed = 7;
  const number = () => 4 + ((seed = (seed * 48271) % 2147483647) % 7);
  const metrics = (who: 'team' | 'player') => rules.matchups.flatMap((kind) => [kind.first, kind.second]).filter((side) => side.who === who).map((side) => side.metric);
  const numbers = (names: string[]) => Object.fromEntries(names.map((name) => [name, number()]));
  const team = (id: string) => {
    const periods = [number(), number(), number(), number()];
    const counts = Object.fromEntries(metrics('team').map((name) => [name, numbers(['FULL_GAME', 'H1', 'H2', 'Q1', 'Q2', 'Q3', 'Q4', 'P1', 'P2', 'P3'])]));
    // The score of a whole game is kept as small as the other numbers
    return { id, score: number(), periods, counts };
  };
  return Array.from({ length: 24 }, (_, i) => {
    const [home, away] = [TEAMS[i % 4], TEAMS[(i + 1 + (i % 3)) % 4]];
    return {
      id: `g${i}`, startTime: `2026-12-${String(i + 1).padStart(2, '0')}T20:00:00.000Z`, home: team(home), away: team(away),
      players: [home, away].flatMap((teamId) => rosterOf(teamId).map(({ id, name }) => ({
        id, name, teamId, minutes: 60, numbers: numbers([...metrics('player'), ...Object.keys(rules.simple), rules.fameMetric]),
      }))),
    } as FinishedGame;
  });
}

for (const rules of LEAGUES) {
  test(`${rules.name}: no automatic pick puts one team's score against the other's`, () => {
    assert.ok(SCORE_METRICS.includes(rules.scoreMetric), `${rules.scoreMetric} is missing in SCORE_METRICS`);
    assert.equal(getSportConfig(rules.sport.toUpperCase()).scoreMetric, rules.scoreMetric);
    for (const { key, first, second } of rules.matchups) {
      assert.ok(![first, second].every((side) => side.who === 'team' && SCORE_METRICS.includes(side.metric)), key);
    }
    const form = new RecentForm(results(rules), rules);
    const info = (id: string) => ({ id, name: `City ${id}`, short: `Team${id}` });
    const games = Array.from({ length: 80 }, (_, i) =>
      makeBets({ externalId: `n${i}`, home: info('1'), away: info('2'), rosters: { home: rosterOf('1'), away: rosterOf('2') } }, form));
    for (const bet of games.flat()) assert.ok(!isScoreAgainstScore(bet.config), bet.displayText);
    assert.ok(games.every((bets) => bets.length === BETS_PER_GAME), games.map((bets) => bets.length).join());
  });
}

test('what counts as one score against the other', () => {
  const side = (subject_type: string, subject_id: string, metric: string, time_period = 'FULL_GAME') => ({ subject_type, subject_id, subject_name: subject_id, metric, time_period });
  const compare = (participant_1: object, participant_2: object, more = {}) => isScoreAgainstScore({ type: 'COMPARISON', participant_1, participant_2, ...more });
  assert.ok(compare(side('TEAM', '1', 'points'), side('TEAM', '2', 'points')));
  assert.ok(compare(side('TEAM', '1', 'goals', 'P1'), side('TEAM', '2', 'goals', 'P1'), { spread: { direction: '-', value: 1.5 } }));
  assert.ok(compare(side('TEAM', '1', 'points', 'H1'), side('TEAM', '2', 'points', 'Q4')));
  assert.ok(!compare(side('TEAM', '1', 'goals'), side('PLAYER', '9', 'shots')));
  assert.ok(!compare(side('PLAYER', '8', 'points'), side('PLAYER', '9', 'points')));
  assert.ok(!compare(side('TEAM', '1', 'points', 'Q1'), side('TEAM', '2', 'assists')));
  assert.ok(!isScoreAgainstScore({ type: 'THRESHOLD', participant: side('TEAM', '1', 'points'), operator: 'OVER', threshold: 110.5 }));
  assert.ok(!isScoreAgainstScore(null));
});
