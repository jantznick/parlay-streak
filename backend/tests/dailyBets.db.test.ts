/** Whole daily runs against a real, throwaway Postgres and a made-up data source. Skipped without TEST_DATABASE_URL. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { isScoreAgainstScore } from '@shared/utils/betSides';
import { playersIn } from '../src/services/dailyBets/betRules';
import { isRunDue, makeDailyBets } from '../src/services/dailyBets/dailyBets.service';
import { NBA } from '../src/services/dailyBets/nba';
import { getSampleGames } from '../src/services/dailyBets/samples.service';
import { addDays, easternDay } from '../src/services/dailyBets/easternDay';
import type { FinishedGame, RosterPlayer } from '../src/services/sportsData';
import { league, roster } from './dailyBetsData';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

const NOW = new Date('2026-12-26T15:00:00Z');

class FakeSource {
  finished = league();
  /** Upcoming games by id */
  upcoming = [
    { id: 'u1', startTime: '2026-12-27T01:00:00Z', home: '1', away: '2', status: 'scheduled' },
    { id: 'u2', startTime: '2026-12-27T00:00:00Z', home: '3', away: '4', status: 'scheduled' },
    { id: 'u3', startTime: '2026-12-28T00:00:00Z', home: '5', away: '6', status: 'scheduled' },
  ];
  out = new Set<string>();
  ranked = new Set<string>();
  brokenRosters = new Set<string>();
  calls: string[] = [];

  async getGames(_sport: string, _league: string, date: string): Promise<any[]> {
    this.calls.push(`games ${date}`);
    const teams = (home: string, away: string) => {
      const team = (id: string) => ({ id, name: `Team${id}`, abbreviation: id, displayName: `City ${id}`, ...(this.ranked.has(id) ? { rank: 9 } : {}) });
      return { home: team(home), away: team(away) };
    };
    const toGame = (id: string, startTime: string, home: string, away: string, status: string) => ({
      id, externalId: id, sport: 'BASKETBALL', status, timestamp: new Date(startTime).getTime() / 1000,
      league: { id: 'nba' }, teams: teams(home, away), scores: { home: null, away: null }, metadata: {},
    });
    return [
      ...this.finished.map((g) => toGame(g.id, g.startTime, g.home.id, g.away.id, 'completed')),
      ...this.upcoming.map((g) => toGame(g.id, g.startTime, g.home, g.away, g.status)),
    ].filter((g) => easternDay(new Date(g.timestamp * 1000)) === date);
  }
  async getFinishedGame(_sport: string, _league: string, id: string): Promise<FinishedGame | null> {
    this.calls.push(`finished ${id}`);
    return this.finished.find((g) => g.id === id) ?? null;
  }
  async getRosterPlayers(_sport: string, _league: string, teamId: string): Promise<RosterPlayer[]> {
    this.calls.push(`roster ${teamId}`);
    if (this.brokenRosters.has(teamId)) throw new Error('404');
    return roster(teamId).map((p) => ({ ...p, available: !this.out.has(p.id) }));
  }
  getGameData = async () => assert.fail('not needed');
  getTeamRoster = async () => assert.fail('not needed');
  getSupportedSports = () => [];
}

let source: FakeSource;
const run = (now = NOW) => makeDailyBets(prisma, source, { now, requestGapMs: 0, leagues: [NBA] });
const betsOf = (externalId: string) => prisma.bet.findMany({ where: { game: { externalId } }, orderBy: { priority: 'asc' } });
const pick = async (betId: string) => {
  const user = await prisma.user.findFirstOrThrow();
  return prisma.userBetSelection.create({ data: { userId: user.id, betId, selectedSide: 'over' } });
};
const later = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);

beforeEach(async () => {
  if (!url) return;
  await prisma.dailyBetsRun.deleteMany();
  await prisma.recentGame.deleteMany();
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({ data: { username: 'picker', email: 'picker@example.com' } });
  source = new FakeSource();
});
after(async () => {
  if (url) await prisma.$disconnect();
});

test('a run makes bets for every coming game, and a second run changes nothing and reads only what is new', options, async () => {
  const first = await run();
  assert.equal(first.games, 3);
  assert.deepEqual(first.problems, []);
  assert.equal(first.resultsThrough?.nba, '2026-12-25');
  const before = await prisma.bet.findMany({ orderBy: { id: 'asc' } });
  assert.equal(before.length, first.made);
  assert.ok(before.length >= 12);
  assert.ok(before.every((bet) => bet.source === 'auto' && bet.outcome === 'pending' && bet.hint && bet.level));
  for (const id of ['u1', 'u2', 'u3']) {
    const priorities = (await betsOf(id)).map((bet) => bet.priority);
    assert.deepEqual(priorities, priorities.map((_, i) => i + 1));
  }

  source.calls = [];
  const second = await run(later(1));
  assert.deepEqual([second.made, second.replaced, second.kept], [0, 0, before.length]);
  assert.deepEqual((await prisma.bet.findMany({ orderBy: { id: 'asc' } })).map((bet) => bet.id), before.map((bet) => bet.id));
  assert.ok(!source.calls.some((call) => call.startsWith('finished')));
});

test('new injury: an unpicked bet disappears, a picked one stays for its players but takes no new picks', options, async () => {
  await run();
  const playerBets = (await betsOf('u1')).filter((bet) => playersIn(bet.config).length === 1);
  const [picked, unpicked] = playerBets;
  await pick(picked.id);
  source.out = new Set([...playersIn(picked.config), ...playersIn(unpicked.config)]);

  await run(later(1));
  const after = await betsOf('u1');
  assert.ok(!after.some((bet) => bet.id === unpicked.id));
  assert.match(after.find((bet) => bet.id === picked.id)!.closedReason!, /may not play/);
  assert.ok(after.filter((bet) => bet.id !== picked.id).every((bet) => playersIn(bet.config).every((id) => !source.out.has(id))));
  assert.ok(!(await getSampleGames(prisma, NOW)).flatMap((g) => g.bets).some((bet) => bet.id === picked.id));

  source.out.clear();
  await run(later(2));
  assert.equal((await betsOf('u1')).find((bet) => bet.id === picked.id)!.closedReason, null);
});

test('new results move an unpicked line under a new id, and never a picked one', options, async () => {
  await run();
  const before = await betsOf('u1');
  const [picked] = before.filter((bet) => playersIn(bet.config).length === 1);
  await pick(picked.id);
  // Everybody suddenly scores twice as much
  await prisma.recentGame.deleteMany();
  await prisma.dailyBetsRun.deleteMany();
  source.finished = source.finished.map((g) => ({ ...g, players: g.players.map((p) => ({ ...p, numbers: Object.fromEntries(Object.entries(p.numbers).map(([k, v]) => [k, v * 2])) })) }));

  await run(later(1));
  const after = await betsOf('u1');
  assert.deepEqual(after.find((bet) => bet.id === picked.id)!.config, picked.config);
  for (const bet of after.filter((b) => b.betType === 'THRESHOLD' && playersIn(b.config).length === 1 && b.id !== picked.id)) {
    assert.ok(!before.some((old) => old.id === bet.id), 'a changed line has a new id');
  }
  const players = after.flatMap((bet) => playersIn(bet.config));
  assert.equal(new Set(players).size, players.length);
  assert.ok(after.length <= 6);
});

test('open bets of one score against the other go when nobody picked them, and are replaced; a picked one stays', options, async () => {
  await run();
  const old = async (externalId: string, more = {}) => {
    // As the older version left it: the first of a game's bets, in the place of another one
    const [first] = await betsOf(externalId);
    const side = (id: string) => ({ subject_type: 'TEAM', subject_id: id, subject_name: `City ${id}`, metric: 'points', time_period: 'FULL_GAME' });
    const [home, away] = externalId === 'u1' ? ['1', '2'] : externalId === 'u2' ? ['3', '4'] : ['5', '6'];
    const config = { type: 'COMPARISON', participant_1: side(home), participant_2: side(away), operator: 'GREATER_THAN' };
    return prisma.bet.update({ where: { id: first.id }, data: { autoKey: 'winner', betType: 'COMPARISON', config, displayText: 'Who wins?', ...more } });
  };
  const unpicked = await old('u1');
  const picked = await old('u2');
  // Its game cannot be worked out today, and it goes all the same
  const unreadable = await old('u3', { config: { ...((await old('u3')).config as any), spread: { direction: '-', value: 4.5 } } });
  source.brokenRosters.add('5');
  await pick(picked.id);
  const counts = await Promise.all(['u1', 'u2'].map(async (id) => (await betsOf(id)).length));

  assert.equal(await isRunDue(prisma, later(1)), true, 'it does not wait for the afternoon');
  await run(later(1));
  assert.deepEqual((await prisma.bet.findMany({ where: { id: { in: [unpicked.id, picked.id, unreadable.id] } } })).map((bet) => bet.id), [picked.id]);
  const left = (await prisma.bet.findMany()).filter((bet) => isScoreAgainstScore(bet.config));
  assert.deepEqual(left.map((bet) => [bet.id, bet.outcome, bet.closedReason]), [[picked.id, 'pending', null]]);
  assert.equal(await prisma.userBetSelection.count({ where: { betId: picked.id } }), 1);
  assert.deepEqual(await Promise.all(['u1', 'u2'].map(async (id) => (await betsOf(id)).length)), counts);
  assert.equal(await isRunDue(prisma, later(2)), false, 'a picked one does not start a run every time');
});

test("an admin's work is left alone: edited bets stay, deleted ones do not come back, added ones are not doubled", options, async () => {
  await run();
  const [edited, deleted, copied] = await betsOf('u1');
  await prisma.bet.update({ where: { id: edited.id }, data: { source: 'admin', displayText: 'Mine' } });
  await prisma.bet.delete({ where: { id: deleted.id } });
  await prisma.game.updateMany({ where: { externalId: 'u1' }, data: { removedAutoBets: { push: deleted.autoKey! } } });
  await prisma.bet.delete({ where: { id: copied.id } });
  await prisma.bet.create({ data: { gameId: copied.gameId, betType: copied.betType, config: copied.config as any, displayText: 'Added by hand' } });

  await run(later(1));
  const after = await betsOf('u1');
  assert.equal(after.find((bet) => bet.id === edited.id)!.displayText, 'Mine');
  assert.ok(!after.some((bet) => bet.autoKey === deleted.autoKey));
  assert.ok(!after.some((bet) => bet.autoKey === copied.autoKey));
  assert.ok(after.filter((bet) => bet.autoKey).length <= 5, 'the deleted bet leaves its place empty');
});

test('a postponed game, or one taken off the schedule, takes no new picks; a game that has started is not touched', options, async () => {
  await run();
  const started = (await betsOf('u2')).map((bet) => bet.id);
  source.upcoming[0].status = 'postponed';
  source.upcoming[1].status = 'in_progress';
  source.upcoming.pop();

  // 8:30 PM Eastern: u2 is under way
  const summary = await run(new Date('2026-12-27T00:30:00Z'));
  assert.ok((await betsOf('u1')).every((bet) => bet.closedReason === 'Game postponed.'));
  assert.ok((await betsOf('u3')).every((bet) => /no longer on the schedule/.test(bet.closedReason!)));
  assert.deepEqual((await betsOf('u2')).map((bet) => bet.id), started);
  assert.ok((await betsOf('u2')).every((bet) => bet.closedReason === null));
  assert.ok(summary.closed > 0);
  assert.deepEqual(await getSampleGames(prisma, new Date('2026-12-27T00:30:00Z')), []);

  // It is back on, two days later
  source.upcoming[0] = { ...source.upcoming[0], status: 'scheduled', startTime: '2026-12-29T01:00:00Z' };
  await run(new Date('2026-12-27T01:30:00Z'));
  assert.ok((await betsOf('u1')).every((bet) => bet.closedReason === null));
});

test('without a roster it is not known who is hurt, so that game keeps what it has', options, async () => {
  source.brokenRosters.add('1');
  const summary = await run();
  assert.equal((await betsOf('u1')).length, 0);
  assert.ok((await betsOf('u2')).length > 0);
  assert.equal(summary.problems.length, 1);
});

test('home page samples: open bets of the next day with games, different kinds, nothing private', options, async () => {
  await run();
  const today = await getSampleGames(prisma, NOW);
  assert.deepEqual(today.map((g) => easternDay(new Date(g.startTime))), ['2026-12-26', '2026-12-26']);
  const bets = today.flatMap((g) => g.bets);
  assert.equal(bets.length, 4);
  assert.equal(new Set(bets.map((bet) => bet.id)).size, 4);
  assert.ok(!('source' in bets[0]) && !('autoKey' in bets[0]) && !('metadata' in bets[0]));
  for (const bet of bets) assert.ok(bet.sides.length === 2 && bet.sides.every((side) => side.label && !side.label.startsWith('Side')), bet.displayText);
  assert.ok(today.every((g) => g.openBets >= g.bets.length));

  // Both of today's games have started: tomorrow's
  const tonight = await getSampleGames(prisma, new Date('2026-12-27T02:00:00Z'));
  assert.deepEqual(tonight.map((g) => easternDay(new Date(g.startTime))), ['2026-12-27']);
  assert.deepEqual(await getSampleGames(prisma, new Date('2027-02-01T00:00:00Z')), []);
});

test('a run is due once in the morning and once in the afternoon, and again after a failed one', options, async () => {
  assert.equal(await isRunDue(prisma, NOW), true);
  await run(); // 10 AM Eastern
  assert.equal(await isRunDue(prisma, later(4)), false); // 2 PM
  assert.equal(await isRunDue(prisma, later(5)), true); // 3 PM
  await run(later(5));
  assert.equal(await isRunDue(prisma, later(18)), false); // 4 AM the next day
  assert.equal(await isRunDue(prisma, later(20)), true); // 6 AM

  source.getGames = async () => {
    throw new Error('down');
  };
  const failed = await run(later(20));
  assert.ok(failed.problems.length > 0);
  assert.equal(await isRunDue(prisma, later(20.1)), true);
  assert.equal(await prisma.bet.count({ where: { closedReason: { not: null } } }), 0);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('a league that only wants its biggest games: the others get no picks, and a team that drops out keeps what it has', options, async () => {
  const bigOnly = () => makeDailyBets(prisma, source, { now: NOW, requestGapMs: 0, leagues: [{ ...NBA, isWanted: ({ rankedTeams }) => rankedTeams === 2 }] });
  source.ranked = new Set(['1', '2', '3']);
  await bigOnly();
  assert.equal((await betsOf('u1')).length, 6);
  assert.equal((await betsOf('u2')).length, 0);
  assert.ok(!source.calls.includes('roster 5'));

  source.ranked = new Set(['1']);
  const summary = await bigOnly();
  assert.equal((await betsOf('u1')).length, 6);
  assert.equal(summary.closed, 0);
});
