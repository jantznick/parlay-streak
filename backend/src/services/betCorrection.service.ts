/** Changes the result of a bet that is already settled, and everything that followed from it. */
import type { PrismaClient } from '@prisma/client';
import {
  gameEnd,
  savePickOutcomes,
  toBetOutcome,
  toHandResult,
  toWinningSide,
  type HandResult,
} from './betSettlement.service';
import { countAgain, takeBackResults, type TakenBack } from './streak.service';

export interface Correction {
  from: HandResult;
  to: HandResult;
  reason: string;
  by: { id: string; username: string };
  at: string;
}

/**
 * The bet, its picks and the parlays, points and streaks of everyone who picked it change together or
 * not at all. Insurance keeps the price that was paid. Every correction is kept in the bet's
 * metadata.corrections. Returns null if the bet is not settled or already has this result.
 */
export async function correctResult(
  prisma: PrismaClient,
  betId: string,
  entry: { result: HandResult; reason: string; admin: { id: string; username: string } },
  now: Date = new Date()
) {
  const { result, reason, admin } = entry;
  return prisma.$transaction(
    async (tx) => {
      // One correction of a bet at a time
      await tx.$queryRaw`SELECT id FROM bets WHERE id = ${betId} FOR UPDATE`;
      const bet = await tx.bet.findUniqueOrThrow({ where: { id: betId }, include: { game: true } });
      if (bet.outcome === 'pending') return null;
      const from = toHandResult(bet.config, bet.outcome);
      if (from === result) return null;

      const picks = await tx.userBetSelection.findMany({
        where: { betId },
        select: { userId: true },
        distinct: ['userId'],
        orderBy: { userId: 'asc' }, // the same order every time, so two corrections cannot block each other
      });
      const taken = new Map<string, TakenBack>();
      for (const { userId } of picks) taken.set(userId, await takeBackResults(tx, userId, betId));

      const metadata = (bet.metadata as any) || {};
      const correction: Correction = { from, to: result, reason, by: admin, at: now.toISOString() };
      const saved = await tx.bet.update({
        where: { id: betId },
        data: {
          outcome: toBetOutcome(bet.config, result),
          // A void is dated by when it was entered. Any other result is dated by when it happened, which stays.
          ...(from === 'void'
            ? { resolvedAt: metadata.resolution?.resolutionUTCTime ?? gameEnd(bet.game, now) }
            : {}),
          needsAdminResolution: false,
          adminResolutionNotes: null,
          metadata: { ...metadata, corrections: [...(metadata.corrections || []), correction] },
        },
      });
      const updatedSelections = await savePickOutcomes(
        tx, betId, toWinningSide(result), result === 'void' ? 'void' : 'push'
      );
      for (const [userId, before] of taken) await countAgain(tx, userId, before);

      return { bet: saved, updatedSelections, players: taken.size };
    },
    { maxWait: 10_000, timeout: 120_000 }
  );
}
