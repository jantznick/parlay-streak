/** A real NHL game that ended 2-1 in a shootout, cut down to what settling reads. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { HOCKEY_CONFIG } from '@shared/config/sports/hockey';
import { getBetSideLabels, isScoreAgainstScore } from '@shared/utils/betSides';
import { assessGame, canSettleDuringGame, checkBet, needsBoxScore } from '../src/services/autoSettleRules';
import { resolveBet } from '../src/services/betResolution.service';
import { makeBets, RecentForm } from '../src/services/dailyBets/betRules';
import { numberIn } from '../src/services/dailyBets/matchups';
import { NHL } from '../src/services/dailyBets/nhl';
import { toFinishedGame, toRosterPlayers } from '../src/services/sportsData/espn';
import { competitor, fixture, gameFor, hoursAfterStart, line, participant, setStatus, versus } from './helpers';

const SPORT = 'HOCKEY';
const load = () => fixture('nhl-shootout');
const saved = (data: any) => ({ ...gameFor(data), sport: SPORT });
const id = (data: any, side: 'home' | 'away') => String(competitor(data, side).team.id);
const assess = (data: any) => assessGame(data, saved(data), hoursAfterStart(data, 24));

test('a shootout win is a win, a shutout is a result, a tie is not', () => {
  const data = load();
  assert.equal(assess(data).kind, 'final');
  const winner = versus(participant('TEAM', id(data, 'home'), 'goals'), participant('TEAM', id(data, 'away'), 'goals'));
  assert.deepEqual(checkBet(winner, data, SPORT), { kind: 'ok' });
  assert.equal(needsBoxScore(winner, SPORT), false);
  assert.equal(resolveBet(winner, data, HOCKEY_CONFIG).outcome, competitor(data, 'home').winner ? 'win' : 'loss');

  const shutout = load();
  const [first, second] = shutout.header.competitions[0].competitors;
  Object.assign(first, { score: '0', winner: false, linescores: ['0', '0', '0'].map((displayValue) => ({ displayValue })) });
  Object.assign(second, { score: '2', winner: true, linescores: ['1', '0', '1'].map((displayValue) => ({ displayValue })) });
  assert.equal(assess(shutout).kind, 'final');

  first.score = '2';
  first.linescores[0].displayValue = '2';
  assert.equal(assess(shutout).kind, 'uncertain');
});

test('periods add up to the game, and shootout attempts are no shots', () => {
  const data = load();
  const { box } = HOCKEY_CONFIG;
  for (const side of ['home', 'away'] as const) {
    for (const metric of ['shots', 'hits', 'takeaways', 'faceoffs_won']) {
      assert.ok(box.addsUp(data, metric));
      const parts = (['P1', 'P2', 'P3'] as const).map((period) => box.getStat(metric)(data, id(data, side), 'TEAM', period));
      const whole = box.getStat(metric)(data, id(data, side), 'TEAM')!;
      assert.ok(parts.every((n) => n !== null), `${metric} per period`);
      // The rest is overtime
      assert.ok(parts.reduce((sum: number, n) => sum + n!, 0) <= whole);
    }
    assert.equal(box.getStat('blocked_shots')(data, id(data, side), 'TEAM', 'P1'), null);
  }
  assert.ok(box.addsUp(data, 'saves'));
});

test('a scratched player voids the pick, and no longer once the lineup is incomplete', () => {
  const data = load();
  const pick = line(participant('PLAYER', '1', 'shots'), 1.5);
  assert.equal(checkBet(pick, data, SPORT).kind, 'void');
  data.boxscore.players[0].statistics[0].athletes = [];
  assert.equal(checkBet(pick, data, SPORT).kind, 'problem');
});

test('a pick on a period is settled when the next one has started', () => {
  const data = load();
  const end = data.plays.findIndex((p: any) => p.type.id === '519' && p.period.number === 1);
  const pick = versus(participant('TEAM', id(data, 'home'), 'goals', 'P1'), participant('TEAM', id(data, 'away'), 'goals', 'P1'), { direction: '+', value: 0.5 });
  const now = new Date(new Date(data.plays[end].wallclock).getTime() + 60_000);
  setStatus(data, 'STATUS_IN_PROGRESS', 'in', false);
  data.plays = data.plays.slice(0, end + 1);
  assert.equal(canSettleDuringGame(pick, data, saved(data), now), false);
  data.plays.push({ type: { id: '502' }, period: { number: 2 }, participants: [] });
  assert.equal(canSettleDuringGame(pick, data, saved(data), now), true);
  assert.equal(canSettleDuringGame(line(participant('TEAM', id(data, 'home'), 'shots'), 20.5), data, saved(data), now), false);
});

test('the daily picks of a game: mostly matchups, never on a goalie, settled by the same numbers', () => {
  const data = load();
  const real = toFinishedGame(data, 'hockey')!;
  assert.equal(real.players.length, 36);
  const past = Array.from({ length: 8 }, (_, i) => ({
    ...real, id: `p${i}`, startTime: `2026-12-${10 + i}T00:00:00.000Z`,
    players: real.players.map((p) => ({ ...p, numbers: Object.fromEntries(Object.entries(p.numbers).map(([k, v], j) => [k, v + ((i + j) % 3)])) })),
  }));
  const team = (side: 'home' | 'away') => ({ id: real[side].id, name: side, short: side });
  const rosterOf = (side: 'home' | 'away') => real.players.filter((p) => p.teamId === real[side].id).map((p) => ({ id: p.id, name: p.name, available: true }));
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const bets = makeBets({ externalId: `h${i}`, home: team('home'), away: team('away'), rosters: { home: rosterOf('home'), away: rosterOf('away') } }, new RecentForm(past, NHL));
    assert.ok(bets.length >= 4 && bets.every((bet) => !isScoreAgainstScore(bet.config)));
    for (const { config, displayText } of bets.filter((bet) => bet.autoKey.startsWith('matchup'))) {
      const { participant_1: a, participant_2: b, spread } = config as any;
      assert.deepEqual(checkBet(config, data, SPORT), { kind: 'ok' });
      const margin = numberIn(real, a)! - numberIn(real, b)! + (spread.direction === '+' ? spread.value : -spread.value);
      assert.equal(resolveBet(config, data, HOCKEY_CONFIG).outcome, margin > 0 ? 'win' : 'loss');
      const { side1, side2 } = getBetSideLabels({ betType: 'COMPARISON', config }, { homeTeam: 'home', awayTeam: 'away' });
      assert.ok(!/undefined|_/.test(side1.label + side2.label + displayText), displayText);
      checked++;
    }
  }
  assert.ok(checked >= 15, `${checked} checked`);
});

test('an NHL roster comes in groups', () => {
  const athlete = (athleteId: string, injuries: any[] = []) => ({ id: athleteId, displayName: athleteId, status: { type: 'active' }, injuries });
  const roster = { athletes: [{ position: 'Centers', items: [athlete('a')] }, { position: 'Goalies', items: [athlete('b', [{ status: 'Out' }])] }] };
  assert.deepEqual(toRosterPlayers(roster).map((p) => [p.id, p.available]), [['a', true], ['b', false]]);
});
