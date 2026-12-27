/** Results entered by an admin, in a real, throwaway Postgres. The first test needs no database. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { runAutoSettle } from '../src/services/autoSettle.service';
import { findHandResultProblem, handResultsFor, settleByHand, type HandResult } from '../src/services/betSettlement.service';
import { applySettledResults } from '../src/services/streak.service';
import { fixture, gameFor, hoursAfterStart, line, participant, winnerBet } from './helpers';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);
const admin = { id: 'admin-id', username: 'boss' };
const data = fixture('final');
const now = hoursAfterStart(data, 20);

test('when a result can be entered', () => {
  const at = (hours: number, status: string) => ({ status, startTime: new Date(now.getTime() - hours * 3600_000) });
  const upcoming = { status: 'scheduled', startTime: new Date(Date.now() + 3600_000) };
  assert.ok(findHandResultProblem(upcoming, 'void', now));
  assert.ok(findHandResultProblem(at(2, 'in_progress'), 'over', now));
  assert.equal(findHandResultProblem(at(2, 'in_progress'), 'void', now), null);
  assert.equal(findHandResultProblem(at(2, 'completed'), 'over', now), null);
  assert.equal(findHandResultProblem(at(12, 'in_progress'), 'over', now), null);
  assert.ok(findHandResultProblem(at(30, 'postponed'), 'over', now));
  assert.equal(findHandResultProblem(at(30, 'postponed'), 'void', now), null);
  assert.deepEqual(handResultsFor('EVENT'), ['yes', 'no', 'push', 'void']);
});

const readBet = (id: string) => prisma.bet.findUniqueOrThrow({ where: { id }, include: { selections: true } });
const readUser = () => prisma.user.findFirstOrThrow();

async function addBet(config: any, picks: Array<[side: string, parlayId?: string]>, end: Date | null = null) {
  const { externalId, ...game } = gameFor(data);
  const user = await readUser();
  return prisma.bet.create({
    data: {
      betType: config.type, displayText: 'test', config, needsAdminResolution: true, adminResolutionNotes: 'unclear',
      game: { create: { ...game, status: 'completed', endTime: end } },
      selections: { create: picks.map(([selectedSide, parlayId]) => ({ userId: user.id, selectedSide, parlayId, status: 'locked' })) },
    },
    include: { game: true },
  });
}

async function enter(bet: Awaited<ReturnType<typeof addBet>>, result: HandResult) {
  const saved = await settleByHand(prisma, bet, { result, reason: 'checked by hand', admin }, now);
  await applySettledResults(prisma);
  return saved;
}

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({ data: { username: 'tester', email: 'tester@example.com' } });
});
after(async () => { if (url) await prisma.$disconnect(); });

test('saves the result with who, when and why, and counts it once', options, async () => {
  const bet = await addBet(winnerBet(data), [['participant_2']]);
  assert.ok(await enter(bet, 'participant_2'));

  const saved = await readBet(bet.id);
  assert.deepEqual([saved.outcome, saved.needsAdminResolution, saved.selections[0].outcome], ['loss', false, 'win']);
  assert.deepEqual((saved.metadata as any).settledByHand, {
    result: 'participant_2', reason: 'checked by hand', by: admin, at: now.toISOString(),
  });
  assert.equal(saved.resolvedAt?.getTime(), hoursAfterStart(data, 2.5).getTime());
  assert.equal((await readUser()).currentStreak, 1);

  assert.equal(await enter(bet, 'participant_1'), null);
  assert.deepEqual(await readBet(bet.id), saved);
  assert.equal((await readUser()).currentStreak, 1);
});

test('automatic settling leaves it alone', options, async () => {
  const bet = await addBet(winnerBet(data), [['participant_1']]);
  await enter(bet, 'void');
  await runAutoSettle(prisma, { getGameData: async () => { throw new Error('not expected'); } }, now);
  assert.equal((await readBet(bet.id)).outcome, 'void');
  assert.equal((await readUser()).currentStreak, 0);
});

test('under, push and event results', options, async () => {
  const under = await addBet({ ...line(participant('PLAYER', '1'), 5), operator: 'UNDER' }, [['under'], ['over']]);
  await enter(under, 'under');
  const saved = await readBet(under.id);
  assert.equal(saved.outcome, 'win');
  assert.deepEqual(Object.fromEntries(saved.selections.map((s) => [s.selectedSide, s.outcome])), { under: 'win', over: 'loss' });

  const push = await addBet(line(participant('PLAYER', '1'), 5), [['over']]);
  await enter(push, 'push');
  assert.equal((await readBet(push.id)).selections[0].outcome, 'push');

  const event = await addBet({ type: 'EVENT' }, [['no']]);
  await enter(event, 'yes');
  assert.deepEqual([(await readBet(event.id)).outcome, (await readBet(event.id)).selections[0].outcome], ['win', 'loss']);
});

test('finishes the parlay, and a late entry lands in the order the games ended', options, async () => {
  const user = await readUser();
  const parlay = await prisma.parlay.create({ data: { userId: user.id, betCount: 3, parlayValue: 4, status: 'locked' } });
  const legs = [];
  for (const hours of [2, 3, 4]) legs.push(await addBet(winnerBet(data), [['participant_1', parlay.id]], hoursAfterStart(data, hours)));
  const earlierLoss = await addBet(winnerBet(data), [['participant_1']], hoursAfterStart(data, 1));

  await enter(legs[0], 'participant_1');
  await enter(legs[1], 'void');
  assert.equal((await prisma.parlay.findUniqueOrThrow({ where: { id: parlay.id } })).status, 'locked');
  await enter(legs[2], 'participant_1');
  const finished = await prisma.parlay.findUniqueOrThrow({ where: { id: parlay.id } });
  assert.deepEqual([finished.status, finished.parlayValue], ['won', 2]);
  assert.equal((await readUser()).currentStreak, 2);

  await enter(earlierLoss, 'participant_2'); // ended before the parlay, so it must not reset it
  assert.equal((await readUser()).currentStreak, 2);
});
