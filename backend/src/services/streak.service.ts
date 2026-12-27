/**
 * Finishes parlays, a lost one at its first miss, and keeps every player's streak right.
 *
 * Results can arrive out of order, so a streak is never just added to: each result is one
 * row in streak_history, and the streak is worked out again from the player's rows in the
 * order the games ended. The rules themselves are in streakRules.ts.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger';
import { evaluateParlay, replayStreak, sortEvents, type StreakEvent } from './streakRules';

type Tx = Prisma.TransactionClient;

const OPEN_PARLAY = ['building', 'locked', 'pending'];

const duePicks = {
  parlayId: null,
  status: 'resolved',
  outcome: { in: ['win', 'loss'] },
  streakEntry: null,
} satisfies Prisma.UserBetSelectionWhereInput;

const dueParlays = {
  status: { in: OPEN_PARLAY },
  OR: [
    { selections: { some: { status: 'resolved', outcome: 'loss' } } },
    { selections: { some: {}, every: { status: 'resolved', outcome: { not: null } } } },
  ],
} satisfies Prisma.ParlayWhereInput;

export interface StreakSummary {
  parlaysFinished: number;
  singlesCounted: number;
}

/** Count every settled result that has not been counted yet. Safe to run at any time, any number of times. */
export async function applySettledResults(prisma: PrismaClient): Promise<StreakSummary> {
  const [picks, parlays] = await Promise.all([
    prisma.userBetSelection.findMany({ where: duePicks, select: { userId: true }, distinct: ['userId'] }),
    prisma.parlay.findMany({ where: dueParlays, select: { userId: true }, distinct: ['userId'] }),
  ]);

  const summary: StreakSummary = { parlaysFinished: 0, singlesCounted: 0 };
  for (const userId of new Set([...picks, ...parlays, ...(await findEarlierMisses(prisma))].map((row) => row.userId))) {
    try {
      const counted = await prisma.$transaction((tx) => applyForUser(tx, userId));
      summary.parlaysFinished += counted.parlaysFinished;
      summary.singlesCounted += counted.singlesCounted;
    } catch (error: any) {
      // Nothing was saved for this player; the next run tries again.
      logger.error(`Could not update the streak of user ${userId}: ${error.message}`);
    }
  }
  return summary;
}

/**
 * Lost parlays with a miss that happened before the one they were lost at: its result came in later.
 */
function findEarlierMisses(tx: Tx | PrismaClient, userId: string | null = null) {
  return tx.$queryRaw<Array<{ id: string; userId: string; time: Date }>>`
    SELECT p.id, p.user_id AS "userId", min(coalesce(b.resolved_at, g.start_time)) AS time
    FROM parlays p
    JOIN user_bet_selections s ON s.parlay_id = p.id AND s.outcome = 'loss'
    JOIN bets b ON b.id = s.bet_id
    JOIN games g ON g.id = b.game_id
    WHERE p.status = 'lost' AND (${userId}::text IS NULL OR p.user_id = ${userId})
    GROUP BY p.id
    HAVING min(coalesce(b.resolved_at, g.start_time)) < p.last_game_end_time`;
}

async function applyForUser(tx: Tx, userId: string): Promise<StreakSummary> {
  await lockUser(tx, userId);
  return countDue(tx, userId, await readLedger(tx, userId));
}

/** Add a row for every due pick and parlay, then work the streak out again. */
async function countDue(tx: Tx, userId: string, before: Ledger, points = 0): Promise<StreakSummary> {
  const picks = await tx.userBetSelection.findMany({
    where: { ...duePicks, userId },
    include: { bet: { include: { game: true } } },
  });
  for (const pick of picks) {
    const won = pick.outcome === 'win';
    await addRow(tx, {
      userId,
      selectionId: pick.id,
      changeType: won ? 'single_win' : 'single_loss',
      changeAmount: won ? 1 : 0,
      eventTime: endTime(pick.bet),
    });
    if (won) points += 1;
  }

  const parlays = await tx.parlay.findMany({
    where: { ...dueParlays, userId },
    include: { selections: { include: { bet: { include: { game: true } } } } },
  });
  for (const parlay of parlays) {
    const result = evaluateParlay(parlay.selections.map((leg) => ({ outcome: leg.outcome, time: endTime(leg.bet) })));
    if (result.status === 'open') continue;
    const eventTime = result.time;

    await tx.parlay.update({
      where: { id: parlay.id },
      data: {
        status: result.status,
        parlayValue: result.status === 'void' ? 0 : result.value,
        resolvedAt: new Date(),
        lastGameEndTime: eventTime,
        lockedAt: parlay.lockedAt ?? parlay.selections.map((leg) => leg.bet.game.startTime).sort((a, b) => +a - +b)[0],
      },
    });
    // The insurance row of a voided parlay stays, and counts for nothing: see toChange
    if (result.status === 'void') continue;
    const won = result.status === 'won';
    await addRow(tx, {
      userId,
      parlayId: parlay.id,
      changeType: won ? 'parlay_win' : 'parlay_loss',
      changeAmount: won ? result.value : 0,
      eventTime,
    });
    if (won) points += result.value;
  }

  for (const { id, time } of await findEarlierMisses(tx, userId)) {
    await tx.parlay.update({ where: { id }, data: { lastGameEndTime: time } });
    await tx.streakHistory.updateMany({ where: { parlayId: id, changeType: 'parlay_loss' }, data: { eventTime: time } });
  }

  await saveStreak(tx, userId, before, points);
  return { parlaysFinished: parlays.length, singlesCounted: picks.length };
}

export interface TakenBack {
  before: Ledger;
  points: number;
}

/**
 * First half of correcting a settled bet: take back everything a player got or lost by it, as if the
 * bet's picks and parlays had not been counted yet. Locks the player until the transaction ends.
 */
export async function takeBackResults(tx: Tx, userId: string, betId: string): Promise<TakenBack> {
  await lockUser(tx, userId);
  const before = await readLedger(tx, userId);
  const ofThisBet = { userId, selections: { some: { betId } } };
  const rows = {
    userId,
    changeType: { not: 'insurance_deducted' },
    OR: [{ selection: { betId } }, { parlay: ofThisBet }],
  } satisfies Prisma.StreakHistoryWhereInput;

  const won = await tx.streakHistory.aggregate({
    where: { ...rows, changeType: { in: ['single_win', 'parlay_win'] } },
    _sum: { changeAmount: true },
  });
  await tx.streakHistory.deleteMany({ where: rows });
  await tx.parlay.updateMany({
    where: { ...ofThisBet, status: { in: ['won', 'lost', 'void'] } },
    data: { status: 'locked', resolvedAt: null, lastGameEndTime: null },
  });
  return { before, points: -(won._sum.changeAmount ?? 0) };
}

/**
 * Second half, once the picks have their new outcomes: count them like any other result. A parlay whose only
 * miss is gone stays open if it has picks to come.
 */
export async function countAgain(tx: Tx, userId: string, taken: TakenBack): Promise<void> {
  await countDue(tx, userId, taken.before, taken.points);
}

/** When a bet's result was known: the end of its game, or of its quarter or half. */
function endTime(bet: { resolvedAt: Date | null; game: { startTime: Date } }): Date {
  return bet.resolvedAt ?? bet.game.startTime;
}

/** Take the insurance cost off the streak now. The caller has checked that insurance is allowed. */
export async function buyInsurance(
  prisma: PrismaClient,
  parlayId: string,
  userId: string,
  getCost: (parlayValue: number, currentStreak: number) => number,
  now: Date = new Date()
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const user = await lockUser(tx, userId);
    const parlay = await tx.parlay.findUniqueOrThrow({ where: { id: parlayId } });
    if (user.insuranceLocked || parlay.insured) {
      throw Object.assign(new Error('Insurance is locked. Complete an uninsured pick first.'), {
        status: 400,
        code: 'INSURANCE_LOCKED',
      });
    }

    const before = await readLedger(tx, userId);
    const cost = getCost(parlay.parlayValue, user.currentStreak);
    await tx.parlay.update({ where: { id: parlayId }, data: { insured: true, insuranceCost: cost } });
    await tx.user.update({ where: { id: userId }, data: { lastInsuredParlayId: parlayId } });
    await addRow(tx, {
      userId,
      parlayId,
      changeType: 'insurance_deducted',
      changeAmount: -cost,
      eventTime: now,
    });
    await saveStreak(tx, userId, before);
  });
}

/** Take insurance off an open parlay, as if it had never been bought. */
export async function cancelInsurance(prisma: PrismaClient, parlayId: string, userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const user = await lockUser(tx, userId);
    const parlay = await tx.parlay.findUniqueOrThrow({ where: { id: parlayId } });
    if (!parlay.insured || !OPEN_PARLAY.includes(parlay.status)) return;

    const before = await readLedger(tx, userId);
    const { count } = await tx.streakHistory.deleteMany({
      where: { parlayId, changeType: 'insurance_deducted' },
    });
    if (count === 0) {
      // Bought before purchases were written to streak_history: give the cost back directly.
      before.opening += parlay.insuranceCost;
    }
    await tx.parlay.update({ where: { id: parlayId }, data: { insured: false, insuranceCost: 0 } });
    if (user.lastInsuredParlayId === parlayId) {
      await tx.user.update({ where: { id: userId }, data: { lastInsuredParlayId: null, insuranceLocked: false } });
    }
    await saveStreak(tx, userId, before);
  });
}

/** Only one change to a player's streak at a time. */
async function lockUser(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
  return tx.user.findUniqueOrThrow({ where: { id: userId } });
}

async function addRow(
  tx: Tx,
  row: Pick<Prisma.StreakHistoryUncheckedCreateInput, 'userId' | 'parlayId' | 'selectionId' | 'changeType' | 'changeAmount' | 'eventTime'>
) {
  // The streak before and after is filled in by saveStreak
  await tx.streakHistory.create({ data: { ...row, oldStreak: 0, newStreak: 0 } });
}

async function readEvents(tx: Tx, userId: string) {
  return toEvents(await tx.streakHistory.findMany({ where: { userId }, include: eventDetails }));
}

/** What toEvents needs to know about each streak_history row. */
export const eventDetails = {
  parlay: { select: { createdAt: true, insured: true, status: true } },
  selection: { select: { createdAt: true } },
} satisfies Prisma.StreakHistoryInclude;

/** Rows of streak_history as streak events, in the order they happened. */
export function toEvents<T extends Prisma.StreakHistoryGetPayload<{ include: typeof eventDetails }>>(rows: T[]) {
  return sortEvents(
    rows.map((row) => ({
      id: row.id,
      time: row.eventTime,
      pickedAt: row.selection?.createdAt ?? row.parlay?.createdAt ?? row.createdAt,
      change: toChange(row),
      row,
    }))
  );
}

function toChange(row: {
  changeType: string;
  changeAmount: number;
  parlay: { insured: boolean; status: string } | null;
}): StreakEvent['change'] {
  switch (row.changeType) {
    case 'single_win':
    case 'parlay_win':
      return { type: 'add', points: row.changeAmount };
    case 'insurance_deducted':
      // A voided parlay gives the cost back
      return row.parlay?.status === 'void' ? { type: 'survive' } : { type: 'pay', cost: -row.changeAmount };
    case 'single_loss':
      return { type: 'reset' };
    case 'parlay_loss':
      return row.parlay?.insured ? { type: 'survive' } : { type: 'reset' };
    default:
      throw new Error(`Unknown streak change: ${row.changeType}`);
  }
}

interface Ledger {
  /** The streak the player's rows start from */
  opening: number;
  /** The highest it has been according to them */
  highest: number;
}

async function readLedger(tx: Tx, userId: string): Promise<Ledger> {
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
  const events = await readEvents(tx, userId);
  const opening = events.length > 0 ? events[0].row.oldStreak : user.currentStreak;
  return { opening, highest: replayStreak(opening, events).highest };
}

async function saveStreak(
  tx: Tx,
  userId: string,
  before: Ledger,
  pointsEarned = 0
): Promise<void> {
  const events = await readEvents(tx, userId);
  const { steps, current, highest } = replayStreak(before.opening, events);
  for (const [i, step] of steps.entries()) {
    const { row, change } = events[i];
    // Wins and insurance keep their own size; a loss changes the streak by whatever it was
    const changeAmount = change.type === 'reset' ? step.after - step.before : row.changeAmount;
    if (row.oldStreak !== step.before || row.newStreak !== step.after || row.changeAmount !== changeAmount) {
      await tx.streakHistory.update({
        where: { id: step.id },
        data: { oldStreak: step.before, newStreak: step.after, changeAmount },
      });
    }
  }

  const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
  await tx.user.update({
    where: { id: userId },
    data: {
      currentStreak: current,
      // A late result can show that a streak never got that high. A record from before these rows stays.
      longestStreak: user.longestStreak > before.highest ? Math.max(user.longestStreak, highest) : highest,
      totalPointsEarned: { increment: pointsEarned },
      insuranceLocked: await isInsuranceLocked(tx, user, events),
    },
  });
}

/** Locked from buying insurance until an uninsured result comes in after the insured parlay's own. */
async function isInsuranceLocked(
  tx: Tx,
  user: { lastInsuredParlayId: string | null; insuranceLocked: boolean },
  events: Awaited<ReturnType<typeof readEvents>>
): Promise<boolean> {
  if (!user.lastInsuredParlayId) return false;
  const insured = await tx.parlay.findUnique({ where: { id: user.lastInsuredParlayId } });
  if (!insured || insured.status === 'void') return false;
  if (OPEN_PARLAY.includes(insured.status)) return true;
  return !events.some(
    ({ time, row }) =>
      row.changeType !== 'insurance_deducted' && !row.parlay?.insured && time > insured.lastGameEndTime!
  );
}
