import test from 'node:test';
import assert from 'node:assert/strict';
import { BETS_PER_GAME, makeBets, normalChance, playersIn, RecentForm, type GameInput } from '../src/services/dailyBets/betRules';
import { addDays, daysBetween, easternDay } from '../src/services/dailyBets/easternDay';
import { checkBet, isAutoSettleBet } from '../src/services/autoSettleRules';
import { getSportConfig, resolveBet } from '../src/services/betResolution.service';
import { numberIn } from '../src/services/dailyBets/matchups';
import { toFinishedGame, toRosterPlayers } from '../src/services/sportsData/espn';
import { game, league, PLAYERS_PER_TEAM, roster } from './dailyBetsData';
import { fixture } from './helpers';

const input = (externalId: string, home = '1', away = '2', change: Partial<GameInput['rosters']> = {}): GameInput => ({
  externalId,
  home: { id: home, name: `City ${home}`, short: `Team${home}` },
  away: { id: away, name: `City ${away}`, short: `Team${away}` },
  rosters: { home: roster(home), away: roster(away), ...change },
});
const form = new RecentForm(league());
/** Many games between different teams, so every variant of the rules comes by */
const many = Array.from({ length: 60 }, (_, i) => {
  const home = String((i % 6) + 1);
  const away = String(((i + 1 + (i % 4)) % 6) + 1);
  return home === away ? null : makeBets(input(`4019${i}`, home, away), form);
}).filter((bets) => bets !== null);

test('every bet is one the app can settle by itself, with a line that cannot be hit exactly', () => {
  assert.ok(many.length > 40);
  for (const bet of many.flat()) {
    const config = bet.config as any;
    assert.ok(isAutoSettleBet(config));
    assert.equal(bet.betType, config.type);
    const line = config.threshold ?? config.spread?.value;
    if (line !== undefined) assert.equal(line % 1, 0.5);
    assert.ok(bet.displayText.endsWith(bet.autoKey.startsWith('matchup') ? ' a tie.' : '?') && bet.displayText.length <= 255 && bet.hint.length <= 255);
    assert.ok(!/NaN|undefined|Infinity/.test(JSON.stringify(bet)));
  }
});

test('both sides stay close: never more than 70 percent for one of them', () => {
  for (const { chance, level, autoKey } of many.flat()) {
    const favorite = Math.max(chance, 1 - chance);
    assert.ok(favorite <= 0.7);
    assert.equal(level, autoKey.startsWith('player') && favorite > 0.58 ? 'easier' : 'even');
  }
  const levels = new Set(many.flat().map((bet) => bet.level));
  assert.deepEqual([...levels].sort(), ['easier', 'even']);
});

test('no duplicates: a subject once per game, and a player in one bet at most', () => {
  for (const bets of many) {
    assert.ok(bets.length >= 4 && bets.length <= BETS_PER_GAME);
    assert.equal(new Set(bets.map((bet) => bet.autoKey)).size, bets.length);
    const players = bets.flatMap((bet) => playersIn(bet.config));
    assert.equal(new Set(players).size, players.length);
  }
});

test('most bets of a game are odd matchups, different within a game and from game to game', () => {
  const matchups = many.map((bets) => bets.filter((bet) => bet.autoKey.startsWith('matchup')));
  for (const own of matchups) {
    assert.ok(own.length >= 3, `${own.length} matchups`);
    assert.equal(new Set(own.map((bet) => bet.autoKey.split(':')[1].replace(/-Q\d$/, ''))).size, own.length);
  }
  assert.ok(new Set(matchups.flat().map((bet) => bet.autoKey.split(':')[1])).size >= 12);
  for (const bet of matchups.flat()) {
    const { participant_1: a, participant_2: b, spread } = bet.config as any;
    assert.notEqual(`${a.metric} ${a.time_period}`, `${b.metric} ${b.time_period}`);
    assert.notEqual(a.subject_id.split('-')[0], b.subject_id.split('-')[0]);
    // The sentence about the tie and the head start says what the config does
    const helped = spread.direction === '+' ? a : b;
    const name = helped.subject_type === 'TEAM' ? `The ${helped.subject_name.replace('City ', 'Team')}` : helped.subject_name;
    const headStart = spread.value - 0.5;
    assert.match(bet.displayText, new RegExp(`\\? ${name} (starts? ${headStart} up and )?wins? a tie\\.$`));
    assert.equal(/ up and /.test(bet.displayText), headStart > 0);
    assert.ok(headStart <= 4 && Math.abs(bet.chance - 0.5) <= 0.08);
  }
});

test('matchups on a real game are settled by the numbers they were made from, and void if someone sits out', () => {
  const data = fixture('final-overtime');
  const real = toFinishedGame(data)!;
  const team = (side: 'home' | 'away') => ({ id: real[side].id, name: side, short: side });
  const past = Array.from({ length: 8 }, (_, i) => ({ ...real, id: `p${i}`, startTime: `2025-01-${10 + i}T00:00:00.000Z` }));
  const rosterOf = (id: string) => real.players.filter((p) => p.teamId === id).map((p) => ({ id: p.id, name: p.name, available: true }));
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const history = past.map((g, k) => ({ ...g, players: g.players.map((p) => ({ ...p, numbers: { ...p.numbers, rebounds: p.numbers.rebounds + (k % 3), assists: p.numbers.assists + (k % 2), three_pointers_made: p.numbers.three_pointers_made + (k % 4) } })) }));
    const bets = makeBets({ externalId: `r${i}`, home: team('home'), away: team('away'), rosters: { home: rosterOf(real.home.id), away: rosterOf(real.away.id) } }, new RecentForm(history));
    for (const { config } of bets.filter((bet) => bet.autoKey.startsWith('matchup'))) {
      assert.deepEqual(checkBet(config, data), { kind: 'ok' });
      const { participant_1: a, participant_2: b, spread } = config as any;
      const margin = numberIn(real, a)! - numberIn(real, b)! + (spread.direction === '+' ? spread.value : -spread.value);
      assert.equal(resolveBet(config, data, getSportConfig('BASKETBALL')).outcome, margin > 0 ? 'win' : 'loss');
      checked++;
    }
  }
  assert.ok(checked > 10, `${checked} checked`);

  const benched = data.boxscore.players.flatMap((group: any) => group.statistics[0].athletes).find((line: any) => line.didNotPlay && !line.stats?.length);
  const absent = { subject_type: 'PLAYER', subject_id: String(benched.athlete.id), subject_name: 'Bench', metric: 'rebounds', time_period: 'FULL_GAME' };
  const rival = { subject_type: 'TEAM', subject_id: real.home.id, subject_name: 'home', metric: 'three_pointers_made', time_period: 'Q1' };
  const config = { type: 'COMPARISON', participant_1: absent, participant_2: rival, operator: 'GREATER_THAN', spread: { direction: '-', value: 0.5 } };
  assert.equal(checkBet(config as any, data).kind, 'void');
});

test('the same input gives the same bets', () => {
  assert.deepEqual(makeBets(input('77'), new RecentForm(league().reverse())), makeBets(input('77'), form));
});

test('an injured player, one who left the team, and one who has not played lately get no bet', () => {
  const [star] = playersIn(makeBets(input('77'), form).find((bet) => bet.autoKey.startsWith('player'))!.config);
  const teamId = star.split('-')[0];
  const side = teamId === '1' ? 'home' : 'away';
  const without = (change: (players: ReturnType<typeof roster>) => ReturnType<typeof roster>) =>
    makeBets(input('77', '1', '2', { [side]: change(roster(teamId)) }), form).flatMap((bet) => playersIn(bet.config));

  assert.ok(!without((all) => all.map((p) => (p.id === star ? { ...p, available: false } : p))).includes(star));
  assert.ok(!without((all) => all.filter((p) => p.id !== star)).includes(star));

  const lastTwo = new Set(league().filter((g) => [g.home.id, g.away.id].includes(teamId)).slice(-2).map((g) => g.id));
  const missedTwo = league().map((g) => (lastTwo.has(g.id) ? { ...g, players: g.players.filter((p) => p.id !== star) } : g));
  assert.ok(!makeBets(input('77'), new RecentForm(missedTwo)).flatMap((bet) => playersIn(bet.config)).includes(star));
});

test('a clearly better team has to win by a margin; an unknown team gets no bets', () => {
  // Team 9 beats everybody by 20
  const strong = Array.from({ length: 10 }, (_, i) => game(`s${i}`, addDays('2026-12-01', i), '9', String((i % 6) + 1), 125, 105));
  const bets = makeBets(input('5', '9', '1'), new RecentForm([...league(), ...strong]));
  const winner = bets.find((bet) => bet.autoKey === 'winner')!;
  assert.equal((winner.config as any).participant_1.subject_id, '9');
  assert.equal((winner.config as any).spread.direction, '-');
  assert.match(winner.displayText, /^Will the Team9 beat the Team1 by \d+ or more\?$/);
  assert.equal(winner.level, 'even');
  assert.deepEqual(makeBets(input('5', '1', '30'), form), []);
});

test('the numbers in the text belong to the line', () => {
  for (const bet of many.flat().filter((b) => b.betType === 'THRESHOLD')) {
    assert.ok(bet.displayText.includes(` ${(bet.config as any).threshold + 0.5} or more`), bet.displayText);
  }
});

test('days follow US Eastern time', () => {
  assert.equal(easternDay(new Date('2026-12-28T04:30:00Z')), '2026-12-27');
  assert.equal(easternDay(new Date('2026-07-02T04:30:00Z')), '2026-07-02');
  assert.deepEqual(daysBetween('2026-12-30', addDays('2026-12-30', 3)), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.ok(Math.abs(normalChance(1) - 0.8413) < 0.0001 && Math.abs(normalChance(-1) - 0.1587) < 0.0001);
});

test('ESPN: a finished game becomes our own shape, an unfinished one or one that does not add up is refused', () => {
  const data = fixture('final-overtime');
  const finished = toFinishedGame(data)!;
  assert.equal(finished.home.periods.length, 5);
  assert.equal(finished.home.periods.reduce((a, b) => a + b, 0), finished.home.score);
  for (const side of [finished.home, finished.away]) {
    const own = finished.players.filter((p) => p.teamId === side.id);
    assert.equal(own.reduce((sum, p) => sum + p.numbers.points, 0), side.score);
    assert.ok(own.every((p) => p.name && p.minutes > 0 && Number.isInteger(p.numbers.three_pointers_made)));
  }
  assert.equal(toFinishedGame(fixture('scheduled')), null);
  assert.equal(toFinishedGame(fixture('postponed')), null);
  data.header.competitions[0].competitors[0].score = '999';
  assert.equal(toFinishedGame(data), null);
});

test('ESPN: only healthy, active players are available', () => {
  const athlete = (id: string, type: string, injuries: any[] = []) => ({ id, displayName: id, status: { type }, injuries });
  assert.deepEqual(
    toRosterPlayers({ athletes: [athlete('a', 'active'), athlete('b', 'active', [{ status: 'Day-To-Day' }]), athlete('c', 'inactive')] }).map((p) => p.available),
    [true, false, false]
  );
  assert.throws(() => toRosterPlayers({ athletes: [] }));
  assert.equal(roster('1').length, PLAYERS_PER_TEAM);
});
