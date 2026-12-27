/** Correcting settled bets, in a real, throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { correctResult } from '../src/services/betCorrection.service';
import { settleByHand, toBetOutcome, toHandResult, type HandResult } from '../src/services/betSettlement.service';
import { getLeaderboard } from '../src/services/leaderboard.service';
import { applySettledResults, buyInsurance } from '../src/services/streak.service';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

const admin = { id: 'admin-id', username: 'boss' };
const hour = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
const later = hour(200);
const HOME: HandResult = 'participant_1';
const AWAY: HandResult = 'participant_2';

/** An unsettled bet on a game that ends at that hour. */
async function addBet(endHour: number) {
  return prisma.bet.create({
    data: {
      betType: 'COMPARISON', displayText: `ends at ${endHour}`, config: { type: 'COMPARISON' },
      game: { create: { sport: 'BASKETBALL', homeTeam: 'Home', awayTeam: 'Away', status: 'completed', startTime: hour(endHour - 3), endTime: hour(endHour) } },
    },
    include: { game: true },
  });
}
type TestBet = Awaited<ReturnType<typeof addBet>>;

const addUser = (username: string) => prisma.user.create({ data: { username, email: `${username}@example.com` } });

/** The home side, as a single pick or as a leg. */
const pick = (userId: string, bet: TestBet, parlayId?: string, selectedSide = 'participant_1') =>
  prisma.userBetSelection.create({ data: { userId, betId: bet.id, selectedSide, parlayId } });

async function addParlay(userId: string, ...bets: TestBet[]) {
  const parlay = await prisma.parlay.create({
    data: { userId, betCount: bets.length, parlayValue: 2 ** (bets.length - 1), status: 'locked', createdAt: hour(0) },
  });
  for (const bet of bets) await pick(userId, bet, parlay.id);
  return parlay;
}

async function settle(bet: TestBet, result: HandResult) {
  await settleByHand(prisma, bet, { result, reason: 'first', admin }, later);
  await applySettledResults(prisma);
}
const correct = (bet: TestBet, result: HandResult, reason = 'corrected') =>
  correctResult(prisma, bet.id, { result, reason, admin }, later);

const readUser = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const readParlay = (id: string) => prisma.parlay.findUniqueOrThrow({ where: { id } });
const numbers = async (id: string) => {
  const user = await readUser(id);
  return [user.currentStreak, user.longestStreak, user.totalPointsEarned];
};
/** Everything a player has, without row ids and times of writing. */
const everything = async (userId: string) => ({
  numbers: await numbers(userId),
  locked: (await readUser(userId)).insuranceLocked,
  rows: (await prisma.streakHistory.findMany({ where: { userId }, orderBy: [{ eventTime: 'asc' }, { changeType: 'asc' }] }))
    .map((r) => [r.changeType, r.changeAmount, r.oldStreak, r.newStreak, r.eventTime.toISOString()]),
  parlays: (await prisma.parlay.findMany({ where: { userId }, orderBy: { id: 'asc' } }))
    .map((p) => [p.id, p.status, p.status === 'void' ? 0 : p.parlayValue, p.lastGameEndTime?.toISOString()]),
  picks: (await prisma.userBetSelection.findMany({ where: { userId }, orderBy: { id: 'asc' } })).map((s) => [s.id, s.outcome]),
});

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
});
after(async () => { if (url) await prisma.$disconnect(); });

test('a bet outcome and the side that won translate both ways', () => {
  const kinds: Array<[any, HandResult[]]> = [
    [{ type: 'COMPARISON' }, ['participant_1', 'participant_2']],
    [{ type: 'THRESHOLD', operator: 'OVER' }, ['over', 'under']],
    [{ type: 'THRESHOLD', operator: 'UNDER' }, ['under', 'over']],
    [{ type: 'EVENT' }, ['yes', 'no']],
  ];
  for (const [config, [own, other]] of kinds) {
    assert.deepEqual([toBetOutcome(config, own), toBetOutcome(config, other)], ['win', 'loss']);
    for (const result of [own, other, 'push', 'void'] as HandResult[]) {
      assert.equal(toHandResult(config, toBetOutcome(config, result)), result);
    }
  }
});

test('a loss that was a win: the streak carries on through it, for both sides of the bet', options, async () => {
  const [home, away] = [await addUser('home'), await addUser('away')];
  const bets = [await addBet(1), await addBet(2), await addBet(3)];
  for (const bet of bets) {
    await pick(home.id, bet);
    await pick(away.id, bet, undefined, 'participant_2');
  }
  await settle(bets[0], HOME);
  await settle(bets[1], AWAY);
  await settle(bets[2], HOME);
  assert.deepEqual([await numbers(home.id), await numbers(away.id)], [[1, 1, 2], [0, 1, 1]]);

  const saved = await correct(bets[1], HOME);
  assert.deepEqual([saved?.players, saved?.updatedSelections], [2, 2]);
  assert.deepEqual([await numbers(home.id), await numbers(away.id)], [[3, 3, 3], [0, 0, 0]]);
});

test('the first miss corrected to a hit opens the parlay again while picks are still to come', options, async () => {
  const user = await addUser('player');
  await prisma.user.update({ where: { id: user.id }, data: { currentStreak: 9, longestStreak: 9 } });
  const bets = [await addBet(1), await addBet(2), await addBet(5)];
  const parlay = await addParlay(user.id, ...bets);
  await settle(bets[0], HOME);
  await settle(bets[1], AWAY);
  assert.deepEqual([(await readParlay(parlay.id)).status, (await readUser(user.id)).currentStreak], ['lost', 0]);

  await correct(bets[1], HOME);
  const open = await readParlay(parlay.id);
  assert.deepEqual([open.status, open.resolvedAt, open.lastGameEndTime], ['locked', null, null]);
  assert.equal((await readUser(user.id)).currentStreak, 9);

  await settle(bets[2], HOME);
  assert.equal((await readParlay(parlay.id)).status, 'won');
  assert.deepEqual(await numbers(user.id), [13, 13, 4]);
});

test('with a second miss the parlay stays lost, from that miss on', options, async () => {
  const user = await addUser('player');
  const bets = [await addBet(2), await addBet(5), await addBet(9)];
  const parlay = await addParlay(user.id, ...bets);
  for (const bet of bets.slice(0, 2)) await settle(bet, AWAY);
  await correct(bets[0], HOME);
  const saved = await readParlay(parlay.id);
  assert.deepEqual([saved.status, saved.lastGameEndTime], ['lost', hour(5)]);
  assert.equal(await prisma.streakHistory.count({ where: { parlayId: parlay.id } }), 1);
});

test('an insured parlay opened again locks insurance again', options, async () => {
  const user = await addUser('player');
  await prisma.user.update({ where: { id: user.id }, data: { currentStreak: 9, longestStreak: 9 } });
  const bets = [await addBet(2), await addBet(5), await addBet(8), await addBet(9)];
  const parlay = await addParlay(user.id, ...bets);
  await buyInsurance(prisma, parlay.id, user.id, () => 3, hour(1));
  await settle(bets[0], AWAY);
  const single = await addBet(4);
  await pick(user.id, single);
  await settle(single, HOME);
  let now = await readUser(user.id);
  assert.deepEqual([now.currentStreak, now.insuranceLocked], [7, false]);

  await correct(bets[0], HOME);
  now = await readUser(user.id);
  assert.deepEqual([now.currentStreak, now.insuranceLocked, (await readParlay(parlay.id)).insured], [7, true, true]);
});

test('a parlay already paid is taken back, and the streak built on it afterwards starts from 0', options, async () => {
  const user = await addUser('player');
  const [first, second, single, last] = [await addBet(1), await addBet(3), await addBet(5), await addBet(7)];
  const parlay = await addParlay(user.id, first, second);
  await pick(user.id, single);
  await pick(user.id, last);
  for (const bet of [first, second, single, last]) await settle(bet, HOME);
  assert.deepEqual(await numbers(user.id), [4, 4, 4]);

  await correct(first, AWAY);
  assert.equal((await readParlay(parlay.id)).status, 'lost');
  assert.deepEqual(await numbers(user.id), [2, 2, 2]);
  const board = await getLeaderboard(prisma, 'monthly', user.id, later);
  assert.equal(board.you?.value, 2);

  await correct(first, 'void'); // now a parlay of one leg
  assert.deepEqual([(await readParlay(parlay.id)).status, (await readParlay(parlay.id)).parlayValue], ['won', 1]);
  assert.deepEqual(await numbers(user.id), [3, 3, 3]);
});

test('a correction of a correction ends exactly where it began, and all of them are kept', options, async () => {
  const user = await addUser('player');
  const [first, second, before, after] = [await addBet(2), await addBet(4), await addBet(1), await addBet(6)];
  await addParlay(user.id, first, second);
  for (const bet of [before, first, after]) await pick(user.id, bet);
  for (const bet of [after, first, before, second]) await settle(bet, HOME);
  const original = await everything(user.id);

  const steps: HandResult[] = [AWAY, 'void', 'push', HOME];
  for (const result of steps) {
    await correct(first, result, `now ${result}`);
    if (result !== HOME) assert.notDeepEqual((await everything(user.id)).rows, original.rows);
  }
  assert.deepEqual(await everything(user.id), original);

  const metadata = (await prisma.bet.findUniqueOrThrow({ where: { id: first.id } })).metadata as any;
  assert.equal(metadata.settledByHand.reason, 'first');
  assert.deepEqual(metadata.corrections.map((c: any) => [c.from, c.to, c.reason, c.by.username]), [
    [HOME, AWAY, `now ${AWAY}`, 'boss'], [AWAY, 'void', 'now void', 'boss'],
    ['void', 'push', 'now push', 'boss'], ['push', HOME, `now ${HOME}`, 'boss'],
  ]);
});

test('an open parlay stays open and uses the corrected leg when it finishes', options, async () => {
  const user = await addUser('player');
  const [first, second] = [await addBet(1), await addBet(3)];
  const parlay = await addParlay(user.id, first, second);
  await settle(first, AWAY);
  await correct(first, HOME);
  assert.equal((await readParlay(parlay.id)).status, 'locked');
  assert.deepEqual(await numbers(user.id), [0, 0, 0]);
  await settle(second, HOME);
  assert.deepEqual(await numbers(user.id), [2, 2, 2]);
});

test('an insured parlay: lost, won, voided and back, at the price that was paid', options, async () => {
  const user = await addUser('player');
  await prisma.user.updateMany({ data: { currentStreak: 20, longestStreak: 20 } });
  const [only, single] = [await addBet(4), await addBet(6)];
  const parlay = await addParlay(user.id, only);
  await buyInsurance(prisma, parlay.id, user.id, () => 5, hour(1));
  await pick(user.id, single);
  await settle(only, AWAY); // survives at 15
  await settle(single, HOME);
  const lost = await everything(user.id);
  assert.deepEqual([lost.numbers, lost.locked], [[16, 20, 1], false]);

  await correct(only, HOME);
  assert.deepEqual(await numbers(user.id), [17, 20, 2]);
  await correct(only, 'void'); // the cost comes back
  assert.deepEqual(await numbers(user.id), [21, 21, 1]);
  await correct(only, AWAY); // and is paid again
  assert.deepEqual(await everything(user.id), lost);
});

test('correcting the only result there is leaves the streak it started from', options, async () => {
  const user = await addUser('player');
  await prisma.user.updateMany({ data: { currentStreak: 7, longestStreak: 9 } });
  const [bet, next] = [await addBet(1), await addBet(2)];
  await pick(user.id, bet);
  await pick(user.id, next);
  await settle(bet, AWAY);
  assert.deepEqual(await numbers(user.id), [0, 9, 0]);
  await correct(bet, 'void');
  assert.deepEqual(await numbers(user.id), [7, 9, 0]);
  await settle(next, HOME);
  assert.deepEqual(await numbers(user.id), [8, 9, 1]);
});

test('refuses the same result and unsettled bets; two at once count once', options, async () => {
  const user = await addUser('player');
  const bet = await addBet(1);
  await pick(user.id, bet);
  assert.equal(await correct(bet, HOME), null);
  await settle(bet, AWAY);
  assert.equal(await correct(bet, AWAY), null);

  const both = await Promise.all([correct(bet, HOME), correct(bet, HOME), applySettledResults(prisma)]);
  assert.equal(both.slice(0, 2).filter(Boolean).length, 1);
  assert.deepEqual(await numbers(user.id), [1, 1, 1]);
  assert.equal(await prisma.streakHistory.count(), 1);
});

test('if one player cannot be recounted, nothing changes for anyone', options, async () => {
  const [good, bad] = [await addUser('good'), await addUser('bad')];
  const bet = await addBet(1);
  await pick(good.id, bet);
  await pick(bad.id, bet);
  await settle(bet, HOME);
  await prisma.streakHistory.create({
    data: { userId: bad.id, oldStreak: 0, newStreak: 0, changeAmount: 0, changeType: 'unknown', eventTime: hour(9) },
  });
  await assert.rejects(correct(bet, AWAY));
  assert.deepEqual(await numbers(good.id), [1, 1, 1]);
  assert.equal((await prisma.bet.findUniqueOrThrow({ where: { id: bet.id } })).outcome, 'win');
});

test('any order of settling and correcting gives what settling right the first time gives', options, async () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const results: HandResult[] = [HOME, AWAY, 'push', 'void'];

  for (let round = 0; round < 12; round++) {
    await prisma.game.deleteMany();
    await prisma.user.deleteMany();
    const [corrected, right] = [await addUser('corrected'), await addUser('right')];
    const plan = Array.from({ length: 8 }, () => ({ end: 1 + random(40), wrong: results[random(4)], right: results[random(4)] }));
    // The same games twice: one player's bets are settled wrong first, the other's right at once
    const [wrongBets, rightBets] = [[] as TestBet[], [] as TestBet[]];
    for (const { end } of plan) { wrongBets.push(await addBet(end)); rightBets.push(await addBet(end)); }
    const madeAt = (n: number) => ({ createdAt: new Date(hour(0).getTime() + n) });
    for (const [user, bets] of [[corrected, wrongBets], [right, rightBets]] as const) {
      for (const [n, legs] of [[0, 1, 2], [2, 3], [4, 5, 6]].entries()) {
        const parlay = await addParlay(user.id, ...legs.map((i) => bets[i]));
        await prisma.parlay.update({ where: { id: parlay.id }, data: madeAt(n) });
      }
      for (const [n, i] of [1, 4, 6, 7].entries()) {
        const single = await pick(user.id, bets[i]);
        await prisma.userBetSelection.update({ where: { id: single.id }, data: madeAt(10 + n) });
      }
    }
    for (const [i, p] of plan.entries()) {
      await settle(wrongBets[i], p.wrong);
      await settle(rightBets[i], p.right);
      const j = random(i + 1); // corrections come in between, some of them more than once
      await correct(wrongBets[j], results[random(4)]);
    }
    for (const [i, p] of plan.entries()) await correct(wrongBets[i], p.right);
    const [a, b] = [await everything(corrected.id), await everything(right.id)];
    assert.deepEqual([a.numbers, a.rows], [b.numbers, b.rows], `round ${round}: ${JSON.stringify(plan)}`);
  }
});
