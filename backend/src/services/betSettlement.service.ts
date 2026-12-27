/**
 * Saves a bet's result and the result of every pick on it.
 * Used by automatic settling, the admin's Resolve button and results an admin enters by hand.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { hasGameStarted } from '../utils/parlayValidation';
import { OVERDUE_MS } from './autoSettleRules';
import type { BetConfig } from '../interfaces';
import type { ResolutionResult } from '@shared/types/betResolution';

export type WinningSide = 'participant_1' | 'participant_2' | 'over' | 'under' | 'yes' | 'no';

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
    throw new Error(`Cannot tell the winning side of a ${config.type} pick`);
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
  resolution: ResolutionResult,
  /** Settled at the end of a quarter or half, so compared once more when the game is over */
  duringGame = false
) {
  const winningSide = getWinningSide(config, resolution);
  return saveResult(prisma, betId, {
    outcome: resolution.outcome!,
    resolvedAt: resolution.resolutionUTCTime || new Date(),
    metadata: {
      ...(duringGame ? { settledDuringGame: true } : {}),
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

export type HandResult = WinningSide | 'push' | 'void';

/** The results an admin can enter for a kind of bet. */
export function handResultsFor(betType: string): HandResult[] {
  const sides: Record<string, WinningSide[]> = {
    COMPARISON: ['participant_1', 'participant_2'],
    THRESHOLD: ['over', 'under'],
    EVENT: ['yes', 'no'],
  };
  return [...(sides[betType] || []), 'push', 'void'];
}

/** Why a result cannot be entered by hand yet, or null if it can. */
export function findHandResultProblem(
  game: { status: string; startTime: Date },
  result: HandResult,
  now: Date
): string | null {
  if (!hasGameStarted(game)) return 'The game has not started yet. Until then, edit or delete the pick.';
  if (result === 'void') return null;
  if (game.status === 'postponed' || game.status === 'canceled') return `The game is ${game.status}. The pick can only be voided.`;
  // ESPN's status can be missing or stuck, so after half a day the admin's word is enough.
  if (game.status !== 'completed' && now.getTime() - game.startTime.getTime() < OVERDUE_MS) {
    return 'The game is not listed as finished. A result can be entered once it is, or 12 hours after the start.';
  }
  return null;
}

/** A game without a saved end is taken to have lasted this long, to keep results in the order games ended. */
const USUAL_GAME_MS = 2.5 * 60 * 60 * 1000;

/** When a game ended, as far as is known. Never later than now. */
export function gameEnd(game: { startTime: Date; endTime: Date | null }, now: Date): Date {
  const end = game.endTime ?? new Date(game.startTime.getTime() + USUAL_GAME_MS);
  return end > now ? now : end;
}

export const toWinningSide = (result: HandResult): WinningSide | null =>
  result === 'push' || result === 'void' ? null : result;

/** The side whose win is saved as the bet's own outcome "win". */
function ownSide(betConfig: unknown): WinningSide {
  const config = betConfig as BetConfig | null;
  if (config?.type === 'THRESHOLD') return config.operator === 'UNDER' ? 'under' : 'over';
  return config?.type === 'EVENT' ? 'yes' : 'participant_1';
}

export function toBetOutcome(config: unknown, result: HandResult): string {
  if (result === 'push' || result === 'void') return result;
  return result === ownSide(config) ? 'win' : 'loss';
}

/** The other way around: which result a settled bet has. */
export function toHandResult(config: unknown, outcome: string): HandResult {
  if (outcome === 'push' || outcome === 'void') return outcome;
  const own = ownSide(config);
  if (outcome === 'win') return own;
  const opposite = { participant_1: 'participant_2', over: 'under', under: 'over', yes: 'no' } as const;
  return opposite[own as keyof typeof opposite];
}

/** Save a result an admin entered, with who, when and why. Returns null if the bet is no longer pending. */
export async function settleByHand(
  prisma: PrismaClient,
  bet: { id: string; config: unknown; game: { startTime: Date; endTime: Date | null } },
  entry: { result: HandResult; reason: string; admin: { id: string; username: string } },
  now: Date
) {
  const { result, reason, admin } = entry;
  return saveResult(prisma, bet.id, {
    outcome: toBetOutcome(bet.config, result),
    resolvedAt: result === 'void' ? now : gameEnd(bet.game, now),
    metadata: { settledByHand: { result, reason, by: admin, at: now } },
    winningSide: toWinningSide(result),
    pickOutcomeWithoutWinner: result === 'void' ? 'void' : 'push',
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

    const updatedSelections = await savePickOutcomes(tx, betId, result.winningSide, result.pickOutcomeWithoutWinner);
    return { bet, updatedSelections };
  });
}

/** Give every pick on a bet its outcome. Returns how many there are. */
export async function savePickOutcomes(
  tx: Prisma.TransactionClient,
  betId: string,
  winningSide: WinningSide | null,
  withoutWinner: 'push' | 'void'
): Promise<number> {
  const save = (where: Prisma.UserBetSelectionWhereInput, outcome: string) =>
    tx.userBetSelection.updateMany({ where: { betId, ...where }, data: { status: 'resolved', outcome } });

  if (winningSide === null) return (await save({}, withoutWinner)).count;
  const winners = await save({ selectedSide: winningSide }, 'win');
  const losers = await save({ selectedSide: { not: winningSide } }, 'loss');
  return winners.count + losers.count;
}
