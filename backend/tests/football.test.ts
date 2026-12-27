/** A real NFL game that ended 13-13 after overtime, cut down to what settling reads. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenDrives, FOOTBALL_CONFIG } from '@shared/config/sports/football';
import { assessGame, canSettleDuringGame, checkBet, completeBoxScore } from '../src/services/autoSettleRules';
import { resolveBet } from '../src/services/betResolution.service';
import { makeBets, RecentForm } from '../src/services/dailyBets/betRules';
import { numberIn } from '../src/services/dailyBets/matchups';
import { NFL } from '../src/services/dailyBets/nfl';
import { toFinishedGame } from '../src/services/sportsData/espn';
import { competitor, fixture, gameFor, hoursAfterStart, line, participant, setStatus, versus } from './helpers';

const SPORT = 'FOOTBALL';
const load = () => flattenDrives(fixture('nfl-tie'));
const saved = (data: any) => ({ ...gameFor(data), sport: SPORT });
const id = (data: any, side: 'home' | 'away') => String(competitor(data, side).team.id);
const { box } = FOOTBALL_CONFIG;

test('a tie is a final score, and a pick on the winner is a push', () => {
  const data = load();
  assert.equal(assessGame(data, saved(data), hoursAfterStart(data, 24)).kind, 'final');
  const winner = versus(participant('TEAM', id(data, 'home')), participant('TEAM', id(data, 'away')));
  assert.deepEqual(checkBet(winner, data, SPORT), { kind: 'ok' });
  assert.equal(resolveBet(winner, data, FOOTBALL_CONFIG).outcome, 'push');
});

test('every number adds up; a listed player without one has zero, a missing player did not play', () => {
  const data = load();
  for (const { value } of FOOTBALL_CONFIG.metrics.filter((m) => m.value !== 'points')) assert.ok(box.addsUp(data, value), value);
  const passer = box.players(data).find((p) => 'passing.passingYards' in p.stats)!;
  assert.equal(box.getStat('passing_yards')(data, passer.id, 'PLAYER'), Number(passer.stats['passing.passingYards']));
  assert.equal(box.getStat('receptions')(data, passer.id, 'PLAYER'), 0);
  assert.equal(checkBet(line(participant('PLAYER', '1', 'receptions'), 4.5), data, SPORT).kind, 'void');

  const receiving = data.boxscore.players[0].statistics.find((t: any) => t.name === 'receiving');
  receiving.athletes[0].stats[0] = String(Number(receiving.athletes[0].stats[0]) + 1);
  assert.equal(checkBet(line(participant('PLAYER', passer.id, 'receptions'), 4.5), data, SPORT).kind, 'problem');
});

test('a quarter ends with the play that ends it, also the half', () => {
  const data = load();
  const ends = data.plays.filter((p: any) => p.type.id === '412').map((p: any) => p.period.number);
  assert.deepEqual([1, 2, 3, 4].map((n) => ends.includes(n)), [true, true, true, true]);
  const last = data.plays.findIndex((p: any) => p.type.id === '412' && p.period.number === 2);
  const half = versus(participant('TEAM', id(data, 'home'), 'points', 'H1'), participant('TEAM', id(data, 'away'), 'points', 'H1'), { direction: '-', value: 0.5 });
  setStatus(data, 'STATUS_IN_PROGRESS', 'in', false);
  data.plays = data.plays.slice(0, last + 1);
  const at = (minutes: number) => new Date(new Date(data.plays[last].wallclock).getTime() + minutes * 60_000);
  assert.equal(canSettleDuringGame(half, data, saved(data), at(5)), false);
  assert.equal(canSettleDuringGame(half, data, saved(data), at(11)), true);
  assert.equal(resolveBet(half, data, FOOTBALL_CONFIG).outcome, 'win'); // 10-7
});

test('the daily picks of a game are mostly matchups, settled by the same numbers', () => {
  const data = load();
  const real = toFinishedGame(data, 'football')!;
  assert.equal(new Set(real.players.map((p) => p.id)).size, real.players.length);
  const past = Array.from({ length: 8 }, (_, i) => ({ ...real, id: `p${i}`, startTime: `2026-1${Math.floor(i / 4)}-0${1 + (i % 4) * 2}T18:00:00.000Z`,
    home: { ...real.home, score: 20 + i }, away: { ...real.away, score: 27 - i },
    players: real.players.map((p) => ({ ...p, numbers: Object.fromEntries(Object.entries(p.numbers).map(([k, v], j) => [k, v + ((i + j) % 3)])) })) }));
  const team = (side: 'home' | 'away') => ({ id: real[side].id, name: side, short: side });
  const rosterOf = (side: 'home' | 'away') => real.players.filter((p) => p.teamId === real[side].id).map((p) => ({ id: p.id, name: p.name, available: true }));
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const bets = makeBets({ externalId: `f${i}`, home: team('home'), away: team('away'), rosters: { home: rosterOf('home'), away: rosterOf('away') } }, new RecentForm(past, NFL));
    for (const { config } of bets.filter((bet) => bet.autoKey.startsWith('matchup'))) {
      const { participant_1: a, participant_2: b, spread } = config as any;
      assert.deepEqual(checkBet(config, data, SPORT), { kind: 'ok' });
      const margin = numberIn(real, a)! - numberIn(real, b)! + (spread.direction === '+' ? spread.value : -spread.value);
      assert.equal(resolveBet(config, data, FOOTBALL_CONFIG).outcome, margin > 0 ? 'win' : 'loss');
      checked++;
    }
  }
  assert.ok(checked >= 20, `${checked} checked`);
});

test("a kicker whose team never kicked for points has 0, one who did not play voids the pick", () => {
  const data = load();
  const kicking = data.boxscore.players[0].statistics.find((t: any) => t.name === 'kicking');
  kicking.athletes = [];
  const kicker = { ...participant('PLAYER', '77', 'kicking_points'), subject_name: 'Al Van Boot' };
  const pick = line(kicker, 5.5);
  assert.equal(checkBet(pick, completeBoxScore(data, [pick], SPORT), SPORT).kind, 'void');
  data.plays.push({ id: 'k', type: { id: '53', text: 'Kickoff' }, text: 'A.Van Boot kicks 60 yards from NE 35 to NYJ 5.', period: { number: 1 } });
  const complete = completeBoxScore(data, [pick], SPORT);
  assert.deepEqual(checkBet(pick, complete, SPORT), { kind: 'ok' });
  const result = resolveBet(pick, complete, FOOTBALL_CONFIG);
  assert.deepEqual([result.outcome, (result as any).resolutionStatSnapshot.participant.stat], ['loss', 0]);
  assert.equal(kicking.athletes.length, 0);
});
