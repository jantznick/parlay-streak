/**
 * Saves a bet's result and the result of every pick on it.
 * Used by the admin's Resolve button and by automatic settling.
 */
import type { PrismaClient } from '@prisma/client';
import type { BetConfig } from '../interfaces';
import type { ResolutionResult } from '@shared/types/betResolution';

export type WinningSide = 'participant_1' | 'participant_2' | 'over' | 'under';

/** Which side won, from the numbers the bet was resolved with. Null means a push. */
export function getWinningSide(config: BetConfig, resolution: ResolutionResult): WinningSide | null {
  const snapshot = resolution.resolutionStatSnapshot as any;
  let left: unknown;
  let right: unknown;
  let sides: [WinningSide, WinningSide];

  if (config.type === 'COMPARISON') {
    left = snapshot?.participant_1?.adjustedStat;
    right = snapshot?.participant_2?.adjustedStat;
    sides = ['participant_1', 'participant_2'];
  } else if (config.type === 'THRESHOLD') {
    left = snapshot?.participant?.stat;
    right = snapshot?.threshold;
    sides = ['over', 'under'];
  } else {
    throw new Error(`Cannot tell the winning side of a ${config.type} bet`);
  }

  // Without this check a missing number would look like a push.
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    throw new Error('Cannot tell the winning side: a result number is missing');
  }
  if (left === right) return null;
  return (left as number) > (right as number) ? sides[0] : sides[1];
}

/**
 * Save the result once. The bet and its picks change together or not at all, and a bet
 * that is no longer pending is left alone (returns null).
 */
export async function settleBet(
  prisma: PrismaClient,
  betId: string,
  config: BetConfig,
  resolution: ResolutionResult
) {
  const winningSide = getWinningSide(config, resolution);
  return saveResult(prisma, betId, {
    outcome: resolution.outcome!,
    resolvedAt: resolution.resolutionUTCTime || new Date(),
    metadata: {
      resolution: {
        resolutionEventTime: resolution.resolutionEventTime,
        resolutionUTCTime: resolution.resolutionUTCTime,
        resolutionQuarter: resolution.resolutionQuarter,
        resolutionStatSnapshot: resolution.resolutionStatSnapshot,
      },
    },
    winningSide,
    pickOutcomeWithoutWinner: 'push',
  });
}

/** Void a bet: it counts neither for nor against anyone who picked it. */
export async function voidBet(prisma: PrismaClient, betId: string, reason: string, now: Date) {
  return saveResult(prisma, betId, {
    outcome: 'void',
    resolvedAt: now,
    metadata: { voidReason: reason },
    winningSide: null,
    pickOutcomeWithoutWinner: 'void',
  });
}

async function saveResult(
  prisma: PrismaClient,
  betId: string,
  result: {
    outcome: string;
    resolvedAt: Date;
    metadata: object;
    winningSide: WinningSide | null;
    pickOutcomeWithoutWinner: 'push' | 'void';
  }
) {
  return prisma.$transaction(async (tx) => {
    // Claim the bet first, so the button and the automatic pass cannot both settle it.
    const claimed = await tx.bet.updateMany({
      where: { id: betId, outcome: 'pending' },
      data: {
        outcome: result.outcome,
        resolvedAt: result.resolvedAt,
        lastFetchedAt: new Date(),
        needsAdminResolution: false,
        adminResolutionNotes: null,
      },
    });
    if (claimed.count === 0) return null;

    const saved = await tx.bet.findUniqueOrThrow({ where: { id: betId } });
    const bet = await tx.bet.update({
      where: { id: betId },
      data: {
        metadata: JSON.parse(JSON.stringify({ ...((saved.metadata as object) || {}), ...result.metadata })),
      },
    });

    let updatedSelections = 0;
    if (result.winningSide === null) {
      const { count } = await tx.userBetSelection.updateMany({
        where: { betId },
        data: { status: 'resolved', outcome: result.pickOutcomeWithoutWinner },
      });
      updatedSelections = count;
    } else {
      const winners = await tx.userBetSelection.updateMany({
        where: { betId, selectedSide: result.winningSide },
        data: { status: 'resolved', outcome: 'win' },
      });
      const losers = await tx.userBetSelection.updateMany({
        where: { betId, selectedSide: { not: result.winningSide } },
        data: { status: 'resolved', outcome: 'loss' },
      });
      updatedSelections = winners.count + losers.count;
    }

    return { bet, updatedSelections };
  });
}
