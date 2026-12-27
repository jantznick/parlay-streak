/** The leaderboards from settled picks in a real, throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { getLeaderboard, LEADERBOARD_SIZE } from '../src/services/leaderboard.service';
import { applySettledResults, buyInsurance } from '../src/services/streak.service';
import { LEADERBOARDS, type LeaderboardName } from '../../shared/types';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

// A Thursday; this week began Monday December 14, this month December 1
const now = new Date('2026-12-17T20:00:00Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000);
const DAY = 24;

const addUser = (username: string, data = {}) =>
  prisma.user.create({ data: { username, email: `${username}@example.com`, ...data } });

async function addPick(userId: string, outcome: string, endedHoursAgo: number, parlayId: string | null = null) {
  const end = hoursAgo(endedHoursAgo);
  const game = await prisma.game.create({
    data: { sport: 'BASKETBALL', homeTeam: 'Home', awayTeam: 'Away', startTime: new Date(end.getTime() - 3 * 3600_000) },
  });
  const bet = await prisma.bet.create({
    data: { gameId: game.id, betType: 'COMPARISON', displayText: 'test', outcome, resolvedAt: end },
  });
  await prisma.userBetSelection.create({
    data: { userId, betId: bet.id, parlayId, selectedSide: 'participant_1', status: 'resolved', outcome },
  });
}

async function addParlay(userId: string, legs: number, outcome: string, endedHoursAgo: number) {
  const parlay = await prisma.parlay.create({
    data: { userId, betCount: legs, parlayValue: 2 ** (legs - 1), status: 'locked' },
  });
  for (let i = 0; i < legs; i++) await addPick(userId, outcome, endedHoursAgo, parlay.id);
  return parlay;
}

async function places(board: LeaderboardName) {
  const { entries } = await getLeaderboard(prisma, board, undefined, now);
  return entries.map((entry) => [entry.rank, entry.username, entry.gained ?? entry.value]);
}

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
});
after(async () => { if (url) await prisma.$disconnect(); });

test('a house player is marked as a bot on every board, a person is not', options, async () => {
  const bot = await addUser('robo');
  await prisma.user.update({ where: { id: bot.id }, data: { isBot: true } });
  const ann = await addUser('ann');
  for (const { id } of [bot, ann]) await addPick(id, 'win', 1);
  await applySettledResults(prisma);
  for (const board of LEADERBOARDS) {
    const { entries } = await getLeaderboard(prisma, board, undefined, now);
    assert.deepEqual(entries.map((entry) => [entry.username, entry.isBot]), [['ann', false], ['robo', true]], board);
  }
});

test('every board ranks the same settled results by its own rule', options, async () => {
  const ann = await addUser('ann');
  await addParlay(ann.id, 5, 'win', 20 * DAY); // November: +16
  await addParlay(ann.id, 3, 'win', 10 * DAY); // this month: +4
  await addPick(ann.id, 'win', 2); //             today: +1

  const bob = await addUser('bob');
  await addParlay(bob.id, 4, 'win', 2 * DAY); //  this week: +8
  await addPick(bob.id, 'loss', 5); //            today: back to 0
  await addParlay(bob.id, 2, 'win', 1); //        today: +2

  const cat = await addUser('cat');
  await addPick(cat.id, 'win', 3);
  await addPick(cat.id, 'loss', 2);
  await addUser('dan'); // never played

  await applySettledResults(prisma);
  assert.deepEqual(await places('current-streak'), [[1, 'ann', 21], [2, 'bob', 2]]);
  assert.deepEqual(await places('longest-streak'), [[1, 'ann', 21], [2, 'bob', 8], [3, 'cat', 1]]);
  assert.deepEqual(await places('total-points'), [[1, 'ann', 21], [2, 'bob', 10], [3, 'cat', 1]]);
  assert.deepEqual(await places('hot-hand'), [[1, 'bob', 2], [2, 'ann', 1]]);
  assert.deepEqual(await places('monthly'), [[1, 'bob', 8], [2, 'ann', 5], [3, 'cat', 1]]);
  assert.deepEqual(await places('weekly'), [[1, 'bob', 8], [2, 'ann', 1], [2, 'cat', 1]]);
});

test('a place changes as soon as a result is counted, also when it arrives late', options, async () => {
  const [ann, bob] = [await addUser('ann'), await addUser('bob')];
  await addPick(ann.id, 'win', 4);
  await addPick(ann.id, 'win', 2);
  await addPick(bob.id, 'win', 2);
  await applySettledResults(prisma);
  assert.deepEqual(await places('current-streak'), [[1, 'ann', 2], [2, 'bob', 1]]);

  await addPick(ann.id, 'loss', 3); // between her two wins
  await applySettledResults(prisma);
  assert.deepEqual(await places('current-streak'), [[1, 'ann', 1], [1, 'bob', 1]]);
  assert.deepEqual(await places('hot-hand'), [[1, 'ann', 1], [1, 'bob', 1]]);
});

test('hot hand shows points per hour, and insurance counts against it', options, async () => {
  const ann = await addUser('ann', { currentStreak: 10, longestStreak: 10 });
  const parlay = await addParlay(ann.id, 4, 'win', 1);
  await buyInsurance(prisma, parlay.id, ann.id, () => 3, hoursAgo(6));
  await applySettledResults(prisma);
  const { entries } = await getLeaderboard(prisma, 'hot-hand', undefined, now);
  assert.deepEqual(entries, [{ rank: 1, username: 'ann', gained: 5, value: 0.21, isYou: false, isBot: false }]);
});

test('results from before the 24 hours or the period do not count', options, async () => {
  const ann = await addUser('ann');
  await addPick(ann.id, 'win', 24.1);
  await addPick(ann.id, 'win', 24 * 3 + 16); // Sunday 11 PM US Eastern
  await applySettledResults(prisma);
  assert.deepEqual(await places('hot-hand'), []);
  assert.deepEqual(await places('weekly'), [[1, 'ann', 1]]);
  assert.deepEqual(await places('monthly'), [[1, 'ann', 2]]);
});

test('a signed-in player outside the top still gets their own place', options, async () => {
  await prisma.user.createMany({
    data: Array.from({ length: LEADERBOARD_SIZE + 5 }, (_, i) => ({
      username: `p${i}`, email: `p${i}@example.com`, currentStreak: 100 + i,
    })),
  });
  const me = await addUser('me', { currentStreak: 3 });
  const idle = await addUser('idle');

  const mine = await getLeaderboard(prisma, 'current-streak', me.id, now);
  assert.equal(mine.entries.length, LEADERBOARD_SIZE);
  assert.ok(mine.entries.every((entry) => !entry.isYou));
  assert.deepEqual(mine.you, { rank: LEADERBOARD_SIZE + 6, username: 'me', value: 3, isYou: true, isBot: false });
  assert.equal((await getLeaderboard(prisma, 'current-streak', idle.id, now)).you, null);

  const leader = await prisma.user.findUniqueOrThrow({ where: { username: `p${LEADERBOARD_SIZE + 4}` } });
  const top = await getLeaderboard(prisma, 'current-streak', leader.id, now);
  assert.deepEqual(top.you, top.entries[0]);
  assert.ok(top.entries[0].isYou);
});

test('nothing but usernames and streak data goes out', options, async () => {
  const ann = await addUser('ann');
  await addPick(ann.id, 'win', 1);
  await applySettledResults(prisma);
  for (const board of ['current-streak', 'longest-streak', 'total-points', 'hot-hand', 'monthly', 'weekly'] as const) {
    const sent = JSON.stringify(await getLeaderboard(prisma, board, ann.id, now));
    assert.ok(sent.includes('"ann"'), board);
    assert.ok(!sent.includes(ann.id) && !sent.includes('example.com'), board);
  }
});
