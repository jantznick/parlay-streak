/**
 * Helper functions for parlay operations
 */

import { PrismaClient } from '@prisma/client';
import { calculateInsuranceCost } from '@shared/utils/parlay';
import { buyInsurance } from '../services/streak.service';

/**
 * Fetches a parlay with its selections and related data
 */
export async function getParlayWithSelections(
  prisma: PrismaClient,
  parlayId: string
) {
  return prisma.parlay.findUnique({
    where: { id: parlayId },
    include: {
      selections: {
        include: {
          bet: {
            include: {
              game: true
            }
          }
        }
      }
    }
  });
}

/**
 * Formats a parlay for API response
 * @param parlay - The parlay object from Prisma
 * @param includeSelections - Whether to include selections in the response
 * @param includeSelectionStatus - Whether to include status in each selection (default: true)
 */
export function formatParlayResponse(parlay: any, includeSelections: boolean = true, includeSelectionStatus: boolean = true) {
  return {
    id: parlay.id,
    betCount: parlay.betCount,
    parlayValue: parlay.parlayValue,
    insured: parlay.insured,
    insuranceCost: parlay.insuranceCost,
    status: parlay.status,
    lockedAt: parlay.lockedAt?.toISOString(),
    resolvedAt: parlay.resolvedAt?.toISOString(),
    lastGameEndTime: parlay.lastGameEndTime?.toISOString(),
    selections: includeSelections && parlay.selections
      ? parlay.selections.map((s: any) => {
          const selection: any = {
            id: s.id,
            bet: s.bet,
            selectedSide: s.selectedSide,
            game: s.bet.game
          };
          if (includeSelectionStatus) {
            selection.status = s.status;
            selection.outcome = s.outcome;
          }
          return selection;
        })
      : undefined,
    createdAt: parlay.createdAt.toISOString()
  };
}

/**
 * Adds insurance to a parlay
 */
export async function addInsuranceToParlay(
  prisma: PrismaClient,
  parlay: any
): Promise<void> {
  if (parlay.betCount < 4) {
    const error: any = new Error('Insurance only available for 4-5 pick parlays');
    error.status = 400;
    error.code = 'VALIDATION_ERROR';
    throw error;
  }

  await buyInsurance(prisma, parlay.id, parlay.userId, (_value, streak) => calculateInsuranceCost(parlay.betCount, streak));
}
