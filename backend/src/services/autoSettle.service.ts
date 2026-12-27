/**
 * Settles NBA, NHL, NFL and college basketball bets by itself: a bet on a quarter, half or period when that is over, the rest after the game. Results from
 * during the game are looked at again when it ends, and every result once more a day later.
 * What may be settled, and when a result is certain, is decided in autoSettleRules.ts.
 */
import type { Bet, Game, Prisma, PrismaClient } from '@prisma/client';
import type { BetConfig } from '../interfaces';
import { logger } from '../utils/logger';
import { getSportConfig, resolveBet } from './betResolution.service';
import { getWinningSide, settleBet, voidBet } from './betSettlement.service';
import { ParlayLockingService } from './parlayLocking.service';
import { applySettledResults } from './streak.service';
import {
  assessGame,
  AUTO_SETTLE_LEAGUES,
  BOX_SCORE_DELAY_MS,
  canSettleDuringGame,
  checkBet,
  completeBoxScore,
  isAutoSettleBet,
  isAutoSettleGame,
  leagueOf,
  needsBoxScore,
  OVERDUE_MS,
  rulesOf,
} from './autoSettleRules';

/** Overdue games are checked this often instead of on every pass. */
const OVERDUE_RECHECK_MS = 60 * 60 * 1000;
/** Statistics can be corrected the next day, so settled bets are compared with ESPN once more after this. */
export const CORRECTION_CHECK_AFTER_MS = 36 * 60 * 60 * 1000;
/** Games older than this are not looked at again. */
const CORRECTION_CHECK_UNTIL_MS = 7 * 24 * 60 * 60 * 1000;

const SPORTS = [...new Set(AUTO_SETTLE_LEAGUES.map(({ sport }) => sport))];

const UNREADABLE = 'The number for this pick is missing, or the play-by-play does not match the box score.';

export interface GameDataSource {
  getGameData(sport: string, league: string, gameId: string): Promise<any>;
}

async function readGame(source: GameDataSource, game: Game, bets: Bet[]): Promise<any> {
  const { sport, league } = leagueOf(game)!;
  const gameData = await source.getGameData(sport, league, game.externalId || '');
  return completeBoxScore(gameData, bets.map((bet) => bet.config as unknown as BetConfig), sport);
}

export interface AutoSettleSummary {
  gamesChecked: number;
  settled: number;
  voided: number;
  waiting: number;
  needsReview: number;
}

/** One pass over every started game that still has unsettled bets. */
export async function runAutoSettle(
  prisma: PrismaClient,
  source: GameDataSource,
  now: Date = new Date()
): Promise<AutoSettleSummary> {
  const summary: AutoSettleSummary = { gamesChecked: 0, settled: 0, voided: 0, waiting: 0, needsReview: 0 };

  const games = await prisma.game.findMany({
    where: {
      sport: { in: SPORTS },
      startTime: { lte: now },
      bets: { some: { outcome: 'pending' } },
    },
    include: { bets: { where: { outcome: 'pending' } } },
    orderBy: { startTime: 'asc' },
  });

  for (const game of games) {
    if (!isAutoSettleGame(game)) continue;
    const bets = game.bets.filter((bet) => isAutoSettleBet(bet.config as unknown as BetConfig));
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
  const gameData = await readGame(source, game, bets);
  const assessment = assessGame(gameData, game, now);

  switch (assessment.kind) {
    case 'waiting': {
      // Keeps the start time right when a game is moved, and closes picks once it is under way.
      await prisma.game.update({
        where: { id: game.id },
        data: { status: assessment.status, startTime: assessment.startTime },
      });
      const early = bets.filter((bet) => canSettleDuringGame(bet.config as unknown as BetConfig, gameData, game, now));
      for (const bet of early) {
        const config = bet.config as unknown as BetConfig;
        const resolution = resolveBet(config, gameData, getSportConfig(rulesOf(game)));
        // Not certain yet: it waits for the end of the game, and nobody has to look at it
        if (resolution.resolved && (await settleBet(prisma, bet.id, config, resolution, true))) summary.settled++;
      }
      const { count } = await prisma.bet.updateMany({
        where: { id: { in: bets.map((bet) => bet.id) }, outcome: 'pending' },
        data: { lastFetchedAt: now, needsAdminResolution: false, adminResolutionNotes: null },
      });
      summary.waiting += count;
      return;
    }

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
        const boxScoreIsFresh =
          assessment.endTime && now.getTime() - assessment.endTime.getTime() < BOX_SCORE_DELAY_MS;
        if (boxScoreIsFresh && needsBoxScore(config, rulesOf(game))) {
          summary.waiting++;
          continue;
        }
        const check = checkBet(config, gameData, rulesOf(game));
        if (check.kind === 'void') {
          if (await voidBet(prisma, bet.id, check.reason, now)) summary.voided++;
          continue;
        }
        const resolution = check.kind === 'ok' ? resolveBet(config, gameData, getSportConfig(rulesOf(game))) : null;
        if (!resolution?.resolved) {
          await flagForReview(prisma, [bet], check.kind === 'problem' ? check.reason : UNREADABLE, now);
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

/**
 * Compare bets settled a day and a half ago with ESPN's numbers now. A settled result is final and is
 * never changed here: a bet that would end differently goes on the admin page's list with both numbers.
 * Each bet is looked at once. Returns how many were listed.
 */
export async function checkForCorrections(
  prisma: PrismaClient,
  source: GameDataSource,
  now: Date = new Date()
): Promise<number> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const games = await prisma.game.findMany({
    where: {
      sport: { in: SPORTS },
      startTime: { gte: ago(CORRECTION_CHECK_UNTIL_MS), lte: ago(CORRECTION_CHECK_AFTER_MS) },
    },
    include: { bets: { where: { outcome: { in: ['win', 'loss', 'push'] } } } },
  });

  let listed = 0;
  for (const game of games) {
    if (!isAutoSettleGame(game)) continue;
    const bets = game.bets.filter((bet) => {
      const metadata = bet.metadata as any;
      // Once an admin has corrected a bet, a person has the last word
      return metadata?.resolution && !metadata.correctionCheck && !metadata.corrections;
    });
    // A failed attempt is tried again after an hour.
    if (bets.length === 0 || bets.every((bet) => bet.lastFetchedAt && bet.lastFetchedAt > ago(OVERDUE_RECHECK_MS))) continue;

    try {
      const gameData = await readGame(source, game, bets);
      if (!gameData?.header?.id) throw new Error('ESPN returned no data');
      const assessment = assessGame(gameData, game, now);
      for (const bet of bets) {
        const reason = assessment.kind === 'final'
          ? findCorrection(bet, gameData, rulesOf(game))
          : `Settled, but the game is no longer listed as final${'reason' in assessment ? `: ${assessment.reason}` : '.'}`;
        await prisma.bet.updateMany({
          // Not if an admin corrected it in the meantime
          where: { id: bet.id, updatedAt: bet.updatedAt },
          data: {
            lastFetchedAt: now,
            metadata: { ...(bet.metadata as Prisma.JsonObject), correctionCheck: { at: now.toISOString(), changed: !!reason } },
            ...(reason ? { needsAdminResolution: true, adminResolutionNotes: reason } : {}),
          },
        });
        if (reason) listed++;
      }
    } catch (error: any) {
      logger.error(`Checking settled bets of game ${game.id} failed: ${error.message}`);
      await prisma.bet.updateMany({ where: { id: { in: bets.map((bet) => bet.id) } }, data: { lastFetchedAt: now } });
    }
  }
  return listed;
}

/**
 * Compare the bets settled during a game with the final numbers, half an hour after it ended. Like above, a
 * different result is listed for the admin and changes nothing by itself. Returns how many were listed.
 */
export async function checkEarlyResults(prisma: PrismaClient, source: GameDataSource, now: Date = new Date()): Promise<number> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const games = await prisma.game.findMany({
    where: { sport: { in: SPORTS }, startTime: { gte: ago(CORRECTION_CHECK_AFTER_MS), lte: now } },
    include: { bets: { where: { metadata: { path: ['settledDuringGame'], equals: true } } } },
  });

  let listed = 0;
  for (const game of games) {
    if (!isAutoSettleGame(game)) continue;
    const bets = game.bets.filter((bet) => !(bet.metadata as any).finalCheck && !(bet.metadata as any).corrections);
    if (bets.length === 0 || bets.every((bet) => bet.lastFetchedAt && bet.lastFetchedAt > ago(BOX_SCORE_DELAY_MS))) continue;
    try {
      const gameData = await readGame(source, game, bets);
      const assessment = assessGame(gameData, game, now);
      const over = assessment.kind === 'final' && now.getTime() - (assessment.endTime ?? game.startTime).getTime() >= BOX_SCORE_DELAY_MS;
      if (assessment.kind === 'final') {
        // With only quarter bets nothing else saves the final score
        const { homeScore, awayScore, endTime } = assessment;
        await prisma.game.update({ where: { id: game.id }, data: { status: 'completed', homeScore, awayScore, ...(endTime ? { endTime } : {}) } });
      }
      for (const bet of bets) {
        const reason = over ? findCorrection(bet, gameData, rulesOf(game)) : null;
        await prisma.bet.updateMany({
          where: { id: bet.id, updatedAt: bet.updatedAt },
          data: {
            lastFetchedAt: now,
            ...(over ? { metadata: { ...(bet.metadata as Prisma.JsonObject), finalCheck: { at: now.toISOString(), changed: !!reason } } } : {}),
            ...(reason ? { needsAdminResolution: true, adminResolutionNotes: reason } : {}),
          },
        });
        if (reason) listed++;
      }
    } catch (error: any) {
      logger.error(`Checking the quarter results of game ${game.id} failed: ${error.message}`);
      await prisma.bet.updateMany({ where: { id: { in: bets.map((bet) => bet.id) } }, data: { lastFetchedAt: now } });
    }
  }
  return listed;
}

/** What is different about a settled bet's result now, or null if it would end the same. */
function findCorrection(bet: Bet, gameData: any, sport: string): string | null {
  const config = bet.config as unknown as BetConfig;
  const saved = (bet.metadata as any).resolution;
  const check = checkBet(config, gameData, sport);
  const fresh = check.kind === 'ok' ? resolveBet(config, gameData, getSportConfig(sport)) : null;
  if (!fresh?.resolved) {
    // Totals that do not add up at the end say nothing about a quarter that did add up when it was settled
    if ((bet.metadata as any).settledDuringGame) return null;
    return `Settled, but the result can no longer be confirmed: ${check.kind === 'ok' ? UNREADABLE : check.reason}`;
  }
  if (getWinningSide(config, fresh) === getWinningSide(config, saved)) return null;

  const numbers = ({ resolutionStatSnapshot: s }: any) =>
    s.participant ? `${s.participant.stat}` : `${s.participant_1.stat} and ${s.participant_2.stat}`;
  return `ESPN corrected the numbers after this was settled (then ${numbers(saved)}, now ${numbers(fresh)}). The settled result was kept.`;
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
      const corrected = (await checkEarlyResults(prisma, source)) + (await checkForCorrections(prisma, source));
      if (corrected > 0) logger.warn(`${corrected} settled bet(s) would end differently with ESPN's numbers now`);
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
