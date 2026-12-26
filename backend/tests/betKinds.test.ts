/** Spreads, player bets and quarter, half and overtime bets, on a real overtime game: Celtics 117 at Clippers 113. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBet } from '../src/services/autoSettleRules';
import { getSportConfig, resolveBet } from '../src/services/betResolution.service';
import { getWinningSide } from '../src/services/betSettlement.service';
import { boxScoreLine, competitor, fixture, line, participant, versus } from './helpers';

const CLIPPERS = '12'; // home: 34 25 25 19 10
const CELTICS = '2'; // away: 33 27 21 22 14
const TATUM = '4065648'; // 24 points: 9 4 3 5 3
const BROWN = '3917376'; // 25 points
const HORFORD = '3213'; // did not play

/** Which side wins, or why the bet is not settled. */
function settle(config: any, data = fixture('final-overtime')) {
  const check = checkBet(config, data);
  if (check.kind !== 'ok') return check.kind;
  const result = resolveBet(config, data, getSportConfig('BASKETBALL'));
  return result.resolved ? getWinningSide(config, result) ?? 'push' : 'unreadable';
}
const stat = (who: ReturnType<typeof participant>, data = fixture('final-overtime')) =>
  (resolveBet(line(who, 0.5), data, getSportConfig('BASKETBALL')).resolutionStatSnapshot as any)?.participant.stat;

test('a spread moves the first team only', () => {
  const [home, away] = [participant('TEAM', CLIPPERS), participant('TEAM', CELTICS)];
  assert.equal(settle(versus(home, away, { direction: '+', value: 4.5 })), 'participant_1');
  assert.equal(settle(versus(home, away, { direction: '+', value: 3.5 })), 'participant_2');
  assert.equal(settle(versus(home, away, { direction: '+', value: 4 })), 'push');
  assert.equal(settle(versus(away, home, { direction: '-', value: 3.5 })), 'participant_1');
  assert.equal(settle(versus(away, home, { direction: '-', value: 4.5 })), 'participant_2');
});

test('team points per quarter, half and overtime; the 2nd half leaves overtime out', () => {
  const points = (period: any) => stat(participant('TEAM', CELTICS, 'points', period));
  assert.deepEqual(['Q1', 'Q2', 'Q3', 'Q4', 'H1', 'H2', 'OT'].map(points), [33, 27, 21, 22, 60, 43, 14]);
  const quarter = (period: any) =>
    settle(versus(participant('TEAM', CLIPPERS, 'points', period), participant('TEAM', CELTICS, 'points', period)));
  assert.deepEqual(['Q1', 'Q2', 'OT'].map(quarter), ['participant_1', 'participant_2', 'participant_2']);
});

test('player points for the game and per quarter', () => {
  assert.equal(settle(line(participant('PLAYER', TATUM), 23.5)), 'over');
  assert.equal(settle(line(participant('PLAYER', TATUM), 24)), 'push');
  assert.equal(settle(versus(participant('PLAYER', TATUM), participant('PLAYER', BROWN))), 'participant_2');
  const points = (period: any) => stat(participant('PLAYER', TATUM, 'points', period));
  assert.deepEqual(['Q1', 'Q2', 'Q3', 'Q4', 'OT', 'H2'].map(points), [9, 4, 3, 5, 3, 8]);
});

test('every statistic is read from the box score, and its quarters add up to it', () => {
  const expected = {
    points: 24, rebounds: 7, assists: 8, steals: 1, blocks: 2, turnovers: 5,
    field_goals_made: 9, field_goals_attempted: 22, three_pointers_made: 4, free_throws_made: 2,
  };
  for (const [metric, total] of Object.entries(expected)) {
    assert.equal(stat(participant('PLAYER', TATUM, metric)), total, metric);
    const parts = (['Q1', 'Q2', 'Q3', 'Q4', 'OT'] as const).map((period) => stat(participant('PLAYER', TATUM, metric, period)));
    assert.equal(parts.reduce((sum, value) => sum + value, 0), total, `${metric} per quarter: ${parts}`);
  }
  const rebounds = (['H1', 'H2', 'OT'] as const).map((period) => stat(participant('TEAM', CELTICS, 'rebounds', period)));
  assert.equal(rebounds.reduce((sum, value) => sum + value, 0), stat(participant('TEAM', CELTICS, 'rebounds')));
});

test('a bet on a player who did not play is void; an unknown player is left for a person', () => {
  assert.equal(settle(line(participant('PLAYER', HORFORD), 5.5)), 'void');
  assert.equal(settle(versus(participant('PLAYER', TATUM), participant('PLAYER', HORFORD))), 'void');
  assert.equal(settle(line(participant('PLAYER', '999'), 5.5)), 'problem');
  assert.equal(settle(versus(participant('PLAYER', '999'), participant('PLAYER', HORFORD))), 'problem');
});

test('"--" minutes do not say whether a player played', () => {
  const data = fixture('final-overtime');
  boxScoreLine(data, TATUM).stats[0] = '--';
  assert.equal(settle(line(participant('PLAYER', TATUM), 5.5), data), 'problem');
});

test('an overtime bet is void without overtime', () => {
  const data = fixture('final');
  const id = competitor(data, 'home').team.id;
  assert.equal(settle(line(participant('TEAM', id, 'points', 'OT'), 5.5), data), 'void');
});

test('numbers that do not add up are left for a person', () => {
  const box = fixture('final-overtime');
  boxScoreLine(box, TATUM).stats[1] = '26'; // points, without the team's total
  assert.equal(settle(line(participant('PLAYER', BROWN), 24.5), box), 'problem');
  assert.equal(settle(line(participant('PLAYER', BROWN, 'rebounds'), 1.5), box), 'over');

  const plays = fixture('final-overtime');
  plays.plays.splice(plays.plays.findIndex((p: any) => p.scoringPlay && p.participants[0].athlete.id === TATUM), 1);
  assert.equal(settle(line(participant('PLAYER', TATUM, 'points', 'Q4'), 4.5), plays), 'unreadable');
  assert.equal(settle(line(participant('PLAYER', TATUM), 23.5), plays), 'over');
});

test('a missing box score, play-by-play or quarter is never read as 0', () => {
  const data = fixture('final-overtime');
  delete data.boxscore;
  assert.equal(settle(line(participant('PLAYER', TATUM), 0.5), data), 'problem');
  assert.equal(settle(line(participant('TEAM', CELTICS, 'rebounds'), 0.5), data), 'problem');

  const noPlays = fixture('final-overtime');
  delete noPlays.plays;
  assert.equal(settle(line(participant('PLAYER', TATUM, 'points', 'Q1'), 0.5), noPlays), 'unreadable');

  const noQuarters = fixture('final-overtime');
  competitor(noQuarters, 'away').linescores = [];
  assert.equal(stat(participant('TEAM', CELTICS, 'points', 'H1'), noQuarters), undefined);
});

test('a bet that makes no sense is left for a person', () => {
  const [home, away] = [participant('TEAM', CLIPPERS), participant('TEAM', CELTICS)];
  assert.equal(settle(versus(home, home)), 'problem');
  assert.equal(settle(versus(home, away, { direction: '+', value: NaN })), 'problem');
  assert.equal(settle(versus(home, away, { direction: 'x' as any, value: 3 })), 'problem');
  assert.equal(settle(line(participant('PLAYER', TATUM, 'dunks'), 1)), 'problem');
  assert.equal(settle(line(participant('TEAM', CELTICS, 'points', 'Q9' as any), 1)), 'unreadable');
  assert.equal(settle({ ...versus(home, away), operator: 'GREATER_EQUAL' }), 'problem');
});

test('a bet is dated by the end of its own period', () => {
  const end = (period: any) =>
    resolveBet(line(participant('TEAM', CELTICS, 'points', period), 1), fixture('final-overtime'), getSportConfig('BASKETBALL'))
      .resolutionUTCTime.toISOString();
  assert.equal(end('Q1'), '2025-01-23T04:02:51.000Z');
  assert.equal(end('H2'), '2025-01-23T06:00:30.000Z'); // the end of Q4
  assert.equal(end('OT'), '2025-01-23T06:22:15.000Z');
});
