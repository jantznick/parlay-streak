/** Finishing parlays and counting streaks in a real, throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { applySettledResults, buyInsurance, cancelInsurance } from '../src/services/streak.service';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

const hour = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
const readUser = () => prisma.user.findFirstOrThrow();
const readParlay = (id: string) => prisma.parlay.findUniqueOrThrow({ where: { id } });
const cost = () => 5;

type Leg = [outcome: string | null, endHour: number];

async function addPick([outcome, endHour]: Leg, parlayId: string | null = null) {
  const game = await prisma.game.create({
    data: { sport: 'BASKETBALL', homeTeam: 'Home', awayTeam: 'Away', startTime: hour(endHour - 3) },
  });
  const bet = await prisma.bet.create({
    data: { gameId: game.id, betType: 'COMPARISON', displayText: 'test', outcome: outcome ?? 'pending', resolvedAt: outcome ? hour(endHour) : null },
  });
  return prisma.userBetSelection.create({
    data: {
      userId: (await readUser()).id,
      betId: bet.id,
      parlayId,
      selectedSide: 'participant_1',
      status: outcome ? 'resolved' : 'selected',
      outcome,
    },
  });
}

async function addParlay(...legs: Leg[]) {
  const parlay = await prisma.parlay.create({
    data: { userId: (await readUser()).id, betCount: legs.length, parlayValue: 2 ** (legs.length - 1), status: 'locked' },
  });
  for (const leg of legs) await addPick(leg, parlay.id);
  return parlay;
}

async function settleLegs(parlayId: string, outcome: string, endHour: number) {
  await prisma.userBetSelection.updateMany({ where: { parlayId, outcome: null }, data: { status: 'resolved', outcome } });
  await prisma.bet.updateMany({
    where: { selections: { some: { parlayId } }, resolvedAt: null },
    data: { outcome, resolvedAt: hour(endHour) },
  });
}

async function setStreak(currentStreak: number) {
  await prisma.user.updateMany({ data: { currentStreak, longestStreak: currentStreak } });
}

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({ data: { username: 'tester', email: 'tester@example.com' } });
});
after(async () => { if (url) await prisma.$disconnect(); });

test('single picks: a win adds one, a loss resets, push and void change nothing', options, async () => {
  await setStreak(4);
  await addPick(['win', 1]);
  await addPick(['push', 2]);
  await addPick(['void', 3]);
  await applySettledResults(prisma);
  assert.equal((await readUser()).currentStreak, 5);
  await addPick(['loss', 4]);
  await applySettledResults(prisma);
  const user = await readUser();
  assert.equal(user.currentStreak, 0);
  assert.equal(user.longestStreak, 5);
  assert.equal(user.totalPointsEarned, 1);
});

test('a won parlay adds its value and is closed', options, async () => {
  const parlay = await addParlay(['win', 1], ['win', 3], ['win', 2]);
  await applySettledResults(prisma);
  const saved = await readParlay(parlay.id);
  assert.equal(saved.status, 'won');
  assert.deepEqual(saved.lastGameEndTime, hour(3));
  assert.ok(saved.lockedAt && saved.resolvedAt);
  assert.equal((await readUser()).currentStreak, 4);
});

test('the first miss loses the parlay; the rest is settled and changes nothing more', options, async () => {
  await setStreak(9);
  const parlay = await addParlay(['win', 1], ['loss', 2], [null, 5]);
  await applySettledResults(prisma);
  let saved = await readParlay(parlay.id);
  assert.deepEqual([saved.status, saved.lastGameEndTime], ['lost', hour(2)]);
  assert.equal((await readUser()).currentStreak, 0);

  await addPick(['win', 3]);
  await settleLegs(parlay.id, 'loss', 5);
  assert.deepEqual(await applySettledResults(prisma), { parlaysFinished: 0, singlesCounted: 1 });
  saved = await readParlay(parlay.id);
  assert.deepEqual([saved.status, saved.lastGameEndTime], ['lost', hour(2)]);
  assert.equal((await readUser()).currentStreak, 1);
  assert.equal(await prisma.streakHistory.count({ where: { parlayId: parlay.id } }), 1);
  assert.equal(await prisma.userBetSelection.count({ where: { parlayId: parlay.id, outcome: 'loss' } }), 2);
});

test('an earlier miss that is settled later moves the loss back to its own time', options, async () => {
  await setStreak(9);
  const parlay = await addParlay(['loss', 6], [null, 2]);
  await addPick(['win', 4]);
  await applySettledResults(prisma);
  assert.equal((await readUser()).currentStreak, 0); // 9, 10 at 4, 0 at 6

  await settleLegs(parlay.id, 'loss', 2);
  await applySettledResults(prisma);
  assert.deepEqual((await readParlay(parlay.id)).lastGameEndTime, hour(2));
  assert.equal((await readUser()).currentStreak, 1); // 0 at 2, 1 at 4
  assert.deepEqual(await applySettledResults(prisma), { parlaysFinished: 0, singlesCounted: 0 });
});

test('no miss yet: the parlay stays open until its last pick', options, async () => {
  const parlay = await addParlay(['win', 1], [null, 5], ['push', 2]);
  await applySettledResults(prisma);
  assert.equal((await readParlay(parlay.id)).status, 'locked');
  await settleLegs(parlay.id, 'win', 5);
  await applySettledResults(prisma);
  const saved = await readParlay(parlay.id);
  assert.deepEqual([saved.status, saved.parlayValue, saved.lastGameEndTime], ['won', 2, hour(5)]);
});

test('voided legs lower the value; all voided leaves the streak alone', options, async () => {
  await setStreak(3);
  const partly = await addParlay(['win', 1], ['void', 30], ['win', 2]);
  const wholly = await addParlay(['void', 30], ['void', 30]);
  await applySettledResults(prisma);
  assert.deepEqual([(await readParlay(partly.id)).status, (await readParlay(partly.id)).parlayValue], ['won', 2]);
  assert.deepEqual((await readParlay(partly.id)).lastGameEndTime, hour(2));
  assert.equal((await readParlay(wholly.id)).status, 'void');
  assert.equal((await readUser()).currentStreak, 5);
});

test('running it again, or twice at once, changes nothing', options, async () => {
  await addPick(['win', 1]);
  await addParlay(['win', 2], ['win', 3]);
  await Promise.all([applySettledResults(prisma), applySettledResults(prisma), applySettledResults(prisma)]);
  const first = await readUser();
  assert.equal(first.currentStreak, 3);
  assert.equal(first.totalPointsEarned, 3);
  assert.deepEqual(await applySettledResults(prisma), { parlaysFinished: 0, singlesCounted: 0 });
  assert.deepEqual(await readUser(), first);
  assert.equal(await prisma.streakHistory.count(), 2);
});

test('a result that arrives late counts at the time its game ended', options, async () => {
  await setStreak(20);
  await addParlay(['win', 10], ['win', 11]);
  await applySettledResults(prisma);
  assert.equal((await readUser()).currentStreak, 22);

  await addPick(['loss', 9]); // earlier game, later news
  await applySettledResults(prisma);
  const user = await readUser();
  assert.equal(user.currentStreak, 2);
  assert.equal(user.longestStreak, 20);
  const rows = await prisma.streakHistory.findMany({ orderBy: { eventTime: 'asc' } });
  assert.deepEqual(rows.map((r) => [r.oldStreak, r.newStreak, r.changeAmount]), [[20, 0, -20], [0, 2, 2]]);
});

test('insurance: a miss keeps the streak, and a later uninsured result unlocks it', options, async () => {
  await setStreak(20);
  const parlay = await addParlay(['win', 5], ['loss', 6], [null, 8], [null, 8]);
  await buyInsurance(prisma, parlay.id, (await readUser()).id, cost, hour(1));
  let user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [15, true]);

  await addPick(['win', 5]); // before the insured parlay's miss: does not unlock
  await applySettledResults(prisma);
  user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [16, true]);

  await addPick(['win', 7]); // after the miss, while the parlay's other picks are still being played
  await applySettledResults(prisma);
  user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [17, false]);

  await settleLegs(parlay.id, 'win', 8);
  await applySettledResults(prisma);
  user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [17, false]);
});

test('insurance: a win gives the full value on top of the cost already paid', options, async () => {
  await setStreak(20);
  const parlay = await addParlay(['win', 5], ['win', 6], ['win', 7], ['win', 8]);
  await buyInsurance(prisma, parlay.id, (await readUser()).id, cost, hour(1));
  await applySettledResults(prisma);
  assert.equal((await readUser()).currentStreak, 23);
});

test('insurance: a fully voided parlay gives the cost back and unlocks', options, async () => {
  await setStreak(20);
  const parlay = await addParlay(['void', 5], ['void', 6], ['void', 7], ['void', 8]);
  await buyInsurance(prisma, parlay.id, (await readUser()).id, cost, hour(1));
  await applySettledResults(prisma);
  const user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [20, false]);
});

test('insurance: buying and canceling at a low streak gives nothing away', options, async () => {
  await setStreak(2);
  const user = await readUser();
  const parlay = await addParlay([null, 5], [null, 6], [null, 7], [null, 8]);
  await buyInsurance(prisma, parlay.id, user.id, cost, hour(1));
  assert.equal((await readUser()).currentStreak, 0);
  await assert.rejects(buyInsurance(prisma, parlay.id, user.id, cost, hour(1)));
  await cancelInsurance(prisma, parlay.id, user.id);
  await cancelInsurance(prisma, parlay.id, user.id);
  const after = await readUser();
  assert.deepEqual([after.currentStreak, after.longestStreak, after.insuranceLocked], [2, 2, false]);
});

test('insurance bought before streak history existed can still be canceled', options, async () => {
  await setStreak(15);
  const parlay = await addParlay([null, 5], [null, 6], [null, 7], [null, 8]);
  await prisma.parlay.update({ where: { id: parlay.id }, data: { insured: true, insuranceCost: 5 } });
  await prisma.user.updateMany({ data: { insuranceLocked: true, lastInsuredParlayId: parlay.id } });
  await cancelInsurance(prisma, parlay.id, (await readUser()).id);
  const user = await readUser();
  assert.deepEqual([user.currentStreak, user.insuranceLocked], [20, false]);
});
