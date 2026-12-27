import test from 'node:test';
import assert from 'node:assert/strict';
import { assessGame, checkBet, isAutoSettleBet, isAutoSettleGame, needsBoxScore } from '../src/services/autoSettleRules';
import { getWinningSide } from '../src/services/betSettlement.service';
import { mapEspnStatus } from '../src/services/espnStatus';
import { hasGameStarted } from '../src/utils/parlayValidation';
import { competitor, fixture, gameFor, hoursAfterStart, line, overUnderBet, participant, setStatus, winnerBet } from './helpers';

const assess = (data: any, hours = 24, game = gameFor(data)) => assessGame(data, game, hoursAfterStart(data, hours));

test('a finished game gives its final score, overtime included', () => {
  const regular = assess(fixture('final'));
  assert.equal(regular.kind, 'final');
  assert.deepEqual(regular.kind === 'final' && [regular.homeScore, regular.awayScore], [104, 107]);

  const overtime = assess(fixture('final-overtime'));
  assert.deepEqual(overtime.kind === 'final' && [overtime.homeScore, overtime.awayScore], [113, 117]);
});

test('a postponed game is held for 24 hours, then voided', () => {
  assert.equal(assess(fixture('postponed'), 2).kind, 'called_off');
  assert.equal(assess(fixture('postponed'), 23.9).kind, 'called_off');
  assert.equal(assess(fixture('postponed'), 24).kind, 'void');
});

test('a canceled game is handled like a postponed one', () => {
  const data = setStatus(fixture('postponed'), 'STATUS_CANCELED', 'post', false);
  const result = assess(data, 30);
  assert.equal(result.kind, 'void');
  assert.equal(result.kind === 'void' && result.status, 'canceled');
});

test('an unfinished game waits, and needs a look after 12 hours', () => {
  assert.equal(assess(fixture('scheduled'), 0.5).kind, 'waiting');
  const live = setStatus(fixture('final'), 'STATUS_IN_PROGRESS', 'in', false);
  assert.equal(assess(live, 2).kind, 'waiting');
  assert.equal(assess(live, 12).kind, 'uncertain');
});

test('a suspended game is not final', () => {
  const data = setStatus(fixture('final'), 'STATUS_SUSPENDED', 'post', false);
  assert.equal(assess(data, 3).kind, 'waiting');
  assert.equal(assess(data, 13).kind, 'uncertain');
});

test('a forfeit is left for a person', () => {
  const data = setStatus(fixture('final'), 'STATUS_FORFEIT', 'post', true);
  assert.equal(assess(data).kind, 'uncertain');
});

test('waits ten minutes after the last play', () => {
  const data = fixture('final');
  const end = new Date(data.meta.lastPlayWallClock).getTime();
  assert.equal(assessGame(data, gameFor(data), new Date(end + 9 * 60 * 1000)).kind, 'waiting');
  assert.equal(assessGame(data, gameFor(data), new Date(end + 10 * 60 * 1000)).kind, 'final');
});

test('without a last-play time, waits until four hours after the start', () => {
  const data = fixture('final');
  delete data.meta;
  assert.equal(assess(data, 3.9).kind, 'waiting');
  assert.equal(assess(data, 4).kind, 'final');
});

const doubtful: Array<[string, (data: any) => void]> = [
  ['a tied final score', (d) => {
    for (const side of ['home', 'away'] as const) {
      competitor(d, side).score = '104';
      competitor(d, side).linescores = [26, 26, 26, 26].map((n) => ({ displayValue: String(n) }));
    }
  }],
  ['a missing score', (d) => { delete competitor(d, 'home').score; }],
  ['a 0-0 final', (d) => { competitor(d, 'home').score = '0'; competitor(d, 'away').score = '0'; }],
  ['a winner that does not match the score', (d) => { competitor(d, 'home').winner = true; }],
  ['quarters that do not add up', (d) => { competitor(d, 'home').linescores[0].displayValue = '99'; }],
  ['missing quarters', (d) => { competitor(d, 'home').linescores = []; }],
  ['no competitors', (d) => { d.header.competitions[0].competitors = []; }],
];
for (const [name, change] of doubtful) {
  test(`leaves the game unsettled with ${name}`, () => {
    const data = fixture('final');
    const game = gameFor(data);
    change(data);
    assert.equal(assess(data, 24, game).kind, 'uncertain');
  });
}

test('leaves the game unsettled when the source answers with nothing or another game', () => {
  const data = fixture('final');
  const game = gameFor(data);
  const now = hoursAfterStart(data, 24);
  assert.equal(assessGame(null, game, now).kind, 'uncertain');
  assert.equal(assessGame({}, game, now).kind, 'uncertain');
  assert.equal(assessGame(fixture('final-overtime'), game, now).kind, 'uncertain');
});

test('comparisons and over/unders are settled automatically, event bets are not', () => {
  const data = fixture('final');
  assert.equal(isAutoSettleBet(winnerBet(data)), true);
  assert.equal(isAutoSettleBet(overUnderBet(data, 'home', 100.5)), true);
  assert.equal(isAutoSettleBet({ type: 'EVENT' } as any), false);
  assert.equal(isAutoSettleBet(null), false);
});

test('only team points do without the box score', () => {
  assert.equal(needsBoxScore(line(participant('TEAM', '2', 'points', 'Q1'), 20)), false);
  assert.equal(needsBoxScore(line(participant('TEAM', '2', 'rebounds'), 20)), true);
  assert.equal(needsBoxScore(line(participant('PLAYER', '1'), 20)), true);
});

test('only NBA and NHL games qualify', () => {
  assert.equal(isAutoSettleGame({ sport: 'BASKETBALL', metadata: { league: { id: 'nba' } } }), true);
  assert.equal(isAutoSettleGame({ sport: 'BASKETBALL', metadata: { league: { id: 'wnba' } } }), false);
  assert.equal(isAutoSettleGame({ sport: 'HOCKEY', metadata: { league: { id: 'nhl' } } }), true);
  assert.equal(isAutoSettleGame({ sport: 'BASKETBALL', metadata: null }), false);
});

test('spots a bet that does not belong to the game', () => {
  const data = fixture('final');
  const other = fixture('final-overtime');
  assert.equal(checkBet(winnerBet(data), data).kind, 'ok');
  assert.equal(checkBet(winnerBet(other), data).kind, 'problem');
  assert.equal(checkBet(overUnderBet(other, 'home', 100.5), data).kind, 'problem');
  assert.equal(checkBet({ ...overUnderBet(data, 'home', 1), threshold: 'abc' as any }, data).kind, 'problem');
});

test('a player who is not in a complete box score did not play; in an incomplete one it is not known', () => {
  const data = fixture('final-overtime');
  const absent = line(participant('PLAYER', '999999'), 10.5);
  assert.equal(checkBet(absent, data).kind, 'void');
  const { statistics: [table] } = data.boxscore.players[0];
  const points = table.keys.indexOf('points');
  const team = data.boxscore.teams[0].statistics.find((s: any) => s.name === 'points');
  table.athletes = table.athletes.filter((a: any) => a.stats?.length).slice(0, 5);
  const total = table.athletes.reduce((sum: number, a: any) => sum + Number(a.stats[points]), 0);
  if (team) team.displayValue = String(total);
  competitor(data, data.header.competitions[0].competitors.find((c: any) => c.team.id === data.boxscore.players[0].team.id).homeAway).score = String(total);
  assert.deepEqual(checkBet(absent, data), { kind: 'problem', reason: '999999 is not listed in this game.' });
});

test('a missing number is an error, not a push', () => {
  const bet = overUnderBet(fixture('final'), 'home', 100);
  assert.equal(getWinningSide(bet, { resolved: true, resolutionStatSnapshot: { participant: { stat: 100 }, threshold: 100 } }), null);
  assert.throws(() => getWinningSide(bet, { resolved: true, resolutionStatSnapshot: { threshold: 100 } }));
});

test('ESPN statuses map to ours; postponed is never "completed"', () => {
  assert.equal(mapEspnStatus({ name: 'STATUS_FINAL', state: 'post', completed: true }), 'completed');
  assert.equal(mapEspnStatus({ name: 'STATUS_POSTPONED', state: 'post', completed: false }), 'postponed');
  assert.equal(mapEspnStatus({ name: 'STATUS_CANCELED', state: 'post', completed: false }), 'canceled');
  assert.equal(mapEspnStatus({ name: 'STATUS_IN_PROGRESS', state: 'in' }), 'in_progress');
  assert.equal(mapEspnStatus({ name: 'STATUS_SCHEDULED', state: 'pre' }), 'scheduled');
  assert.equal(mapEspnStatus(undefined), 'scheduled');
});

test('picks close at the start time even if the saved status is old', () => {
  assert.equal(hasGameStarted({ status: 'scheduled', startTime: new Date(Date.now() - 1000) }), true);
  assert.equal(hasGameStarted({ status: 'scheduled', startTime: new Date(Date.now() + 60000) }), false);
  assert.equal(hasGameStarted({ status: 'postponed', startTime: new Date(Date.now() + 60000) }), true);
});
