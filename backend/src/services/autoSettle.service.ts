/**
 * Settles simple NBA bets by itself once their games are over.
 * What may be settled, and when a result is certain, is decided in autoSettleRules.ts.
 */
import type { Bet, Game, PrismaClient } from '@prisma/client';
import type { BetConfig } from '../interfaces';
import { logger } from '../utils/logger';
import { getSportConfig, resolveBet } from './betResolution.service';
import { settleBet, voidBet } from './betSettlement.service';
import { ParlayLockingService } from './parlayLocking.service';
import { applySettledResults } from './streak.service';
import {
  assessGame,
  AUTO_SETTLE_LEAGUE,
  AUTO_SETTLE_SPORT,
  findBetProblem,
  isAutoSettleGame,
  isSimpleBet,
  OVERDUE_MS,
} from './autoSettleRules';

/** Overdue games are checked this often instead of on every pass. */
const OVERDUE_RECHECK_MS = 60 * 60 * 1000;

export interface GameDataSource {
  getGameData(sport: string, league: string, gameId: string): Promise<any>;
}

export interface AutoSettleSummary {
  gamesChecked: number;
  settled: number;
  voided: number;
  waiting: number;
  needsReview: number;
}

/** One pass over every started game that still has unsettled simple bets. */
export async function runAutoSettle(
  prisma: PrismaClient,
  source: GameDataSource,
  now: Date = new Date()
): Promise<AutoSettleSummary> {
  const summary: AutoSettleSummary = { gamesChecked: 0, settled: 0, voided: 0, waiting: 0, needsReview: 0 };

  const games = await prisma.game.findMany({
    where: {
      sport: AUTO_SETTLE_SPORT,
      startTime: { lte: now },
      bets: { some: { outcome: 'pending' } },
    },
    include: { bets: { where: { outcome: 'pending' } } },
    orderBy: { startTime: 'asc' },
  });

  for (const game of games) {
    if (!isAutoSettleGame(game)) continue;
    const bets = game.bets.filter((bet) => isSimpleBet(bet.config as unknown as BetConfig));
    if (bets.length === 0) continue;

    const overdue = now.getTime() - game.startTime.getTime() >= OVERDUE_MS;
    const checkedRecently = bets.every(
      (bet) => bet.lastFetchedAt && now.getTime() - bet.lastFetchedAt.getTime() < OVERDUE_RECHECK_MS
    );
    if (overdue && checkedRecently) continue;

    summary.gamesChecked++;
    try {
      await settleGame(prisma, source, game, bets, now, summary);
    } catch (error: any) {
      // One bad game must not stop the others. Its bets stay unsettled.
      logger.error(`Automatic settling failed for game ${game.id}: ${error.message}`);
      if (overdue) {
        await flagForReview(prisma, bets, 'The result could not be read. Check the game by hand.', now);
        summary.needsReview += bets.length;
      } else {
        summary.waiting += bets.length;
      }
    }
  }

  return summary;
}

async function settleGame(
  prisma: PrismaClient,
  source: GameDataSource,
  game: Game,
  bets: Bet[],
  now: Date,
  summary: AutoSettleSummary
): Promise<void> {
  const gameData = await source.getGameData(AUTO_SETTLE_SPORT, AUTO_SETTLE_LEAGUE, game.externalId || '');
  const assessment = assessGame(gameData, game, now);

  switch (assessment.kind) {
    case 'waiting':
      // Keeps the start time right when a game is moved, and closes picks once it is under way.
      await prisma.game.update({
        where: { id: game.id },
        data: { status: assessment.status, startTime: assessment.startTime },
      });
      await prisma.bet.updateMany({
        where: { id: { in: bets.map((bet) => bet.id) }, outcome: 'pending' },
        data: { lastFetchedAt: now, needsAdminResolution: false, adminResolutionNotes: null },
      });
      summary.waiting += bets.length;
      return;

    case 'uncertain':
      await flagForReview(prisma, bets, assessment.reason, now);
      summary.needsReview += bets.length;
      return;

    case 'called_off':
    case 'void':
      // ESPN lists a 0-0 score for these games; that is not a result.
      await prisma.game.update({
        where: { id: game.id },
        data: { status: assessment.status, homeScore: null, awayScore: null },
      });
      if (assessment.kind === 'called_off') {
        await flagForReview(prisma, bets, assessment.reason, now);
        summary.needsReview += bets.length;
        return;
      }
      for (const bet of bets) {
        if (await voidBet(prisma, bet.id, assessment.reason, now)) summary.voided++;
      }
      return;

    case 'final':
      await prisma.game.update({
        where: { id: game.id },
        data: {
          status: 'completed',
          homeScore: assessment.homeScore,
          awayScore: assessment.awayScore,
          ...(assessment.endTime ? { endTime: assessment.endTime } : {}),
        },
      });
      for (const bet of bets) {
        const config = bet.config as unknown as BetConfig;
        const problem = findBetProblem(config, gameData);
        const resolution = problem ? null : resolveBet(config, gameData, getSportConfig(game.sport));
        if (!resolution?.resolved) {
          await flagForReview(prisma, [bet], problem || resolution?.reason || 'The bet could not be settled.', now);
          summary.needsReview++;
          continue;
        }
        if (await settleBet(prisma, bet.id, config, resolution)) summary.settled++;
      }
      return;
  }
}

/** Leave the bets unsettled and show the reason on the admin page. */
async function flagForReview(prisma: PrismaClient, bets: Bet[], reason: string, now: Date): Promise<void> {
  await prisma.bet.updateMany({
    where: { id: { in: bets.map((bet) => bet.id) }, outcome: 'pending' },
    data: { needsAdminResolution: true, adminResolutionNotes: reason, lastFetchedAt: now },
  });
}

/** Run a pass now and then every few minutes. Returns a function that stops it. */
export function startAutoSettle(prisma: PrismaClient, source: GameDataSource, intervalMs: number): () => void {
  let running = false;

  const pass = async () => {
    if (running) return;
    running = true;
    try {
      await ParlayLockingService.checkAndLockParlays();
      const summary = await runAutoSettle(prisma, source);
      const streaks = await applySettledResults(prisma);
      if (summary.gamesChecked > 0 || streaks.parlaysFinished > 0 || streaks.singlesCounted > 0) {
        logger.info(`Automatic settling: ${JSON.stringify({ ...summary, ...streaks })}`);
      }
    } catch (error: any) {
      logger.error(`Automatic settling pass failed: ${error.message}`);
    } finally {
      running = false;
    }
  };

  void pass();
  const timer = setInterval(pass, intervalMs);
  return () => clearInterval(timer);
}
