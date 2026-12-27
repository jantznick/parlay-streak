import { Router, Request, Response } from 'express';
import { requireAuth } from '../../middleware/auth';
import { requireAdmin } from '../../middleware/admin';
import { requireFeature } from '../../middleware/featureFlags';
import { PrismaClient } from '@prisma/client';
import { logger } from '../../utils/logger';
import { configKey, resolveBet, getSportConfig } from '../../services/betResolution.service';
import { findHandResultProblem, handResultsFor, settleBet, settleByHand, voidBet, type HandResult } from '../../services/betSettlement.service';
import { correctResult } from '../../services/betCorrection.service';
import { applySettledResults } from '../../services/streak.service';
import { sportsData } from '../../services/sportsData';
import { checkBet, completeBoxScore, isAutoSettleBet, isAutoSettleGame, OVERDUE_MS } from '../../services/autoSettleRules';
import { mapEspnStatus } from '../../services/espnStatus';
import { generateDisplayText } from './utils/betDisplayText';
import { isScoreAgainstScore } from '@shared/utils/betSides';
import type { BetConfig } from '../../interfaces';

/** Settled bets whose numbers ESPN corrected afterwards stay on the review list this long. */
const CORRECTIONS_LISTED_MS = 14 * 24 * 60 * 60 * 1000;

const router = Router();
const prisma = new PrismaClient();

const SCORE_AGAINST_SCORE = "One team's score against the other's is not a pick we make. Try a team's score against a player's number.";

/**
 * @swagger
 * /api/admin/bets:
 *   post:
 *     summary: Create a new bet
 *     tags: [Admin]
 *     security:
 *       - sessionAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - game_id
 *               - bet_type
 *               - config
 *             properties:
 *               game_id:
 *                 type: string
 *               bet_type:
 *                 type: string
 *                 enum: [COMPARISON, THRESHOLD, EVENT]
 *               config:
 *                 type: object
 *               display_text_override:
 *                 type: string
 *     responses:
 *       200:
 *         description: Bet created successfully
 */
router.post('/', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const { game_id, bet_type, config, display_text_override } = req.body;

    if (!game_id || !bet_type || !config) {
      return res.status(400).json({
        success: false,
        error: { message: 'game_id, bet_type, and config are required', code: 'VALIDATION_ERROR' }
      });
    }

    // Validate bet type
    if (!['COMPARISON', 'THRESHOLD', 'EVENT'].includes(bet_type)) {
      return res.status(400).json({
        success: false,
        error: { message: 'Invalid bet_type. Must be COMPARISON, THRESHOLD, or EVENT', code: 'VALIDATION_ERROR' }
      });
    }

    if (isScoreAgainstScore(config)) return refuse(res, 400, 'SCORE_AGAINST_SCORE', SCORE_AGAINST_SCORE);

    // Get game to verify it exists
    const game = await prisma.game.findUnique({
      where: { id: game_id }
    });

    if (!game) {
      return res.status(404).json({
        success: false,
        error: { message: 'Game not found', code: 'NOT_FOUND' }
      });
    }

    // Generate display text
    const displayText = display_text_override || generateDisplayText(bet_type, config);

    // Get current max priority for this game
    const maxPriorityResult = await prisma.bet.aggregate({
      where: { gameId: game_id },
      _max: { priority: true }
    });

    const priority = (maxPriorityResult._max.priority || 0) + 1;

    // Create bet
    const bet = await prisma.bet.create({
      data: {
        gameId: game_id,
        betType: bet_type,
        displayText: displayText as any,
        displayTextOverride: (display_text_override || null) as any,
        config: config as any,
        priority,
        outcome: 'pending',
        description: displayText, // Keep for backward compatibility
        betValue: '', // Keep for backward compatibility
        metadata: {}
      } as any
    });

    logger.info('Bet created', { 
      betId: bet.id, 
      gameId: game_id, 
      betType: bet_type,
      config: JSON.stringify(config),
      displayText
    });

    res.json({
      success: true,
      data: { bet }
    });
  } catch (error: any) {
    logger.error('Error creating bet', { error });
    res.status(500).json({
      success: false,
      error: { message: error.message || 'Failed to create pick', code: 'SERVER_ERROR' }
    });
  }
});

/**
 * @swagger
 * /api/admin/bets/needs-review:
 *   get:
 *     summary: Bets that a person has to look at - unsettled ones whatever their date, and recently settled ones ESPN has corrected
 *     tags: [Admin]
 */
router.get('/needs-review', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const bets = await prisma.bet.findMany({
      where: {
        OR: [
          { outcome: 'pending', needsAdminResolution: true },
          // Kinds of bets that are not settled automatically show up here once their game is long over
          { outcome: 'pending', game: { startTime: { lte: new Date(Date.now() - OVERDUE_MS) } } },
          // Settled, and corrected by ESPN afterwards
          { outcome: { not: 'pending' }, needsAdminResolution: true, resolvedAt: { gte: new Date(Date.now() - CORRECTIONS_LISTED_MS) } }
        ]
      },
      include: {
        game: { select: { homeTeam: true, awayTeam: true, startTime: true, status: true } }
      },
      orderBy: { game: { startTime: 'desc' } },
      take: 100
    });

    res.json({ success: true, data: { bets } });
  } catch (error: any) {
    logger.error('Error loading bets that need review', { error });
    res.status(500).json({
      success: false,
      error: { message: error.message || 'Failed to load picks that need review', code: 'SERVER_ERROR' }
    });
  }
});

/**
 * @swagger
 * /api/admin/bets/{betId}:
 *   patch:
 *     summary: Update a bet
 *     tags: [Admin]
 */
router.patch('/:betId', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const { betId } = req.params;
    const { bet_type, config, display_text_override, priority } = req.body;
    if (isScoreAgainstScore(config)) return refuse(res, 400, 'SCORE_AGAINST_SCORE', SCORE_AGAINST_SCORE);

    const bet = await prisma.bet.findUnique({
      where: { id: betId }
    });

    if (!bet) {
      return res.status(404).json({
        success: false,
        error: { message: 'Pick not found', code: 'NOT_FOUND' }
      });
    }

    const updateData: any = {};

    if (bet_type && config) {
      updateData.betType = bet_type;
      updateData.config = config as any;
      updateData.displayText = display_text_override || generateDisplayText(bet_type, config);
      if (display_text_override !== undefined) {
        updateData.displayTextOverride = display_text_override || null;
      }
      if (bet.source === 'auto') {
        // From now on it is the admin's: the daily run leaves it alone, and the old numbers no longer fit it
        Object.assign(updateData, { source: 'admin', hint: null, level: null });
      }
    }

    if (priority !== undefined) {
      updateData.priority = priority;
    }

    const updated = await prisma.bet.update({
      where: { id: betId },
      data: updateData as any
    });

    logger.info('Bet updated', { betId, updates: Object.keys(updateData) });

    res.json({
      success: true,
      data: { bet: updated }
    });
  } catch (error: any) {
    logger.error('Error updating bet', { error });
    res.status(500).json({
      success: false,
      error: { message: error.message || 'Failed to update pick', code: 'SERVER_ERROR' }
    });
  }
});

/**
 * @swagger
 * /api/admin/bets/{betId}:
 *   delete:
 *     summary: Delete a bet
 *     tags: [Admin]
 */
router.delete('/:betId', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const { betId } = req.params;

    await prisma.$transaction(async (tx) => {
      const { gameId, autoKey } = await tx.bet.delete({ where: { id: betId } });
      // So the daily run does not make it again
      if (autoKey) await tx.game.update({ where: { id: gameId }, data: { removedAutoBets: { push: autoKey } } });
    });

    logger.info('Bet deleted', { betId });

    res.json({
      success: true,
      data: { message: 'Pick deleted successfully' }
    });
  } catch (error: any) {
    logger.error('Error deleting bet', { error });
    res.status(500).json({
      success: false,
      error: { message: error.message || 'Failed to delete pick', code: 'SERVER_ERROR' }
    });
  }
});

/**
 * @swagger
 * /api/admin/bets/{betId}/resolve:
 *   post:
 *     summary: Manually trigger bet resolution for a specific bet
 *     tags: [Admin]
 *     security:
 *       - sessionAuth: []
 *     parameters:
 *       - in: path
 *         name: betId
 *         required: true
 *         schema:
 *           type: string
 *         description: The ID of the bet to resolve
 *     responses:
 *       200:
 *         description: Bet resolved successfully
 *       400:
 *         description: Bet cannot be resolved (e.g., game not complete)
 *       404:
 *         description: Bet not found
 *       500:
 *         description: Server error
 */
router.post('/:betId/resolve', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const { betId } = req.params;

    if (!betId) {
      return res.status(400).json({
        success: false,
        error: { message: 'betId is required', code: 'VALIDATION_ERROR' }
      });
    }

    // Get the bet with its game
    const bet = await prisma.bet.findUnique({
      where: { id: betId },
      include: {
        game: true
      }
    });

    if (!bet) {
      return res.status(404).json({
        success: false,
        error: { message: 'Pick not found', code: 'NOT_FOUND' }
      });
    }

    logger.info('Resolving bet', { betId, gameId: bet.gameId, betType: bet.betType });

    // Check if bet is already resolved
    if (bet.outcome && bet.outcome !== 'pending') {
      return res.status(400).json({
        success: false,
        error: {
          message: `Pick is already resolved with outcome: ${bet.outcome}`,
          code: 'ALREADY_RESOLVED',
          currentOutcome: bet.outcome
        }
      });
    }

    // Check if game has started
    const now = new Date();
    const gameStartTime = new Date(bet.game.startTime);
    
    if (gameStartTime > now) {
      const timeUntilStart = Math.round((gameStartTime.getTime() - now.getTime()) / 1000 / 60); // minutes
      return res.status(400).json({
        success: false,
        error: { 
          message: `Game has not started yet. Start time: ${gameStartTime.toISOString()}. Time until start: ${timeUntilStart} minutes`,
          code: 'GAME_NOT_STARTED',
          gameStartTime: gameStartTime.toISOString(),
          timeUntilStartMinutes: timeUntilStart
        }
      });
    }

    // Check game status - block postponed or canceled games
    const gameStatus = bet.game.status;
    if (gameStatus === 'postponed' || gameStatus === 'canceled') {
      return res.status(400).json({
        success: false,
        error: { 
          message: `Game is ${gameStatus}. Cannot resolve picks for ${gameStatus} games`,
          code: 'GAME_INVALID_STATUS',
          gameStatus
        }
      });
    }

    // Get game metadata to extract sport, league, and external ID
    const gameMetadata = bet.game.metadata as any;
    const apiData = gameMetadata?.apiData;
    const league = gameMetadata?.league;

    if (!apiData || !league) {
      return res.status(400).json({
        success: false,
        error: { message: 'Game metadata missing API data or league information', code: 'VALIDATION_ERROR' }
      });
    }

    // Extract sport and league from metadata
    const leagueId = league.id || league.abbreviation || league.slug;
    const sport = bet.game.sport;
    
    if (!leagueId || !sport) {
      return res.status(400).json({
        success: false,
        error: { message: 'Unable to determine sport or league from game data', code: 'VALIDATION_ERROR' }
      });
    }

    // Get external game ID (ESPN game ID)
    const externalGameId = bet.game.externalId || apiData.id || apiData.externalId;
    
    if (!externalGameId) {
      return res.status(400).json({
        success: false,
        error: { message: 'Unable to determine external game ID', code: 'VALIDATION_ERROR' }
      });
    }

    // Fetch fresh game data from ESPN API
    logger.info(`Fetching game data from ESPN API for bet resolution: betId=${betId}, sport=${sport}, league=${leagueId}, gameId=${externalGameId}, gameExternalId=${bet.game.externalId}`);
    let gameData;
    try {
      gameData = await sportsData.getGameData(sport, leagueId, externalGameId);
      
      // Verify we got valid game data
      if (!gameData) {
        logger.error('Empty response from ESPN API', { sport, league: leagueId, gameId: externalGameId });
        return res.status(500).json({
          success: false,
          error: { 
            message: 'Failed to fetch game data from ESPN API (empty response)',
            code: 'GAME_DATA_FETCH_FAILED',
            url: `ESPN API: /${sport}/${leagueId}/summary?event=${externalGameId}`
          }
        });
      }

      // Check if game has scores/status indicating it has started
      const statusType = gameData?.header?.competitions?.find((competition: any) => String(competition.id) === String(externalGameId))?.status?.type;
      const gameStatusFromApi = statusType?.state;
      logger.info('Game data fetched successfully', { 
        gameId: externalGameId,
        apiGameStatus: gameStatusFromApi,
        hasHeader: !!gameData?.header,
        hasCompetitions: !!gameData?.header?.competitions
      });
      
      if (gameStatusFromApi === 'pre') {
        return res.status(400).json({
          success: false,
          error: { 
            message: 'Game has not started yet according to ESPN API',
            code: 'GAME_NOT_STARTED',
            apiGameStatus: gameStatusFromApi
          }
        });
      }
      // Also for quarter and half bets: their numbers can still be corrected during the game
      if (mapEspnStatus(statusType) !== 'completed') {
        return res.status(400).json({
          success: false,
          error: {
            message: 'The game is not finished yet according to ESPN',
            code: 'GAME_NOT_FINISHED',
            apiGameStatus: gameStatusFromApi
          }
        });
      }

    } catch (error: any) {
      const errorUrl = `ESPN API: /${sport}/${leagueId}/summary?event=${externalGameId}`;
      logger.error(`Error fetching game data from ESPN API in bet resolution: ${error.message || error.name || 'Unknown error'}`);
      logger.error(`URL: ${errorUrl}`);
      logger.error(`Parameters: betId=${betId}, sport=${sport}, league=${leagueId}, gameId=${externalGameId}, gameExternalId=${bet.game.externalId}`);
      logger.error(`Error name: ${error.name}, Error message: ${error.message}`);
      return res.status(500).json({
        success: false,
        error: { 
          message: `Failed to fetch game data from ESPN API: ${error.message || 'Unknown error'}`,
          code: 'GAME_DATA_FETCH_FAILED',
          details: error.message,
          url: errorUrl
        }
      });
    }

    // Get sport config dynamically based on sport
    let sportConfig;
    try {
      sportConfig = getSportConfig(configKey(sport, leagueId));
    } catch (error: any) {
      logger.error('Sport config not found', { sport, error: error.message });
      return res.status(400).json({
        success: false,
        error: { 
          message: error.message || `Sport config not found for: ${sport}`,
          code: 'SPORT_CONFIG_NOT_FOUND'
        }
      });
    }

    // Resolve the bet
    const betConfig = bet.config as unknown as BetConfig;
    if (isAutoSettleGame(bet.game) && isAutoSettleBet(betConfig)) {
      gameData = completeBoxScore(gameData, [betConfig], sport);
      const check = checkBet(betConfig, gameData, configKey(sport, leagueId));
      if (check.kind === 'void') {
        const voided = await voidBet(prisma, betId, check.reason, new Date());
        if (!voided) {
          return res.status(400).json({
            success: false,
            error: { message: 'Pick was already resolved', code: 'ALREADY_RESOLVED' }
          });
        }
        await applySettledResults(prisma);
        logger.info('Bet voided', { betId, reason: check.reason });
        return res.json({
          success: true,
          data: {
            bet: voided.bet,
            resolution: { resolved: true, outcome: 'void', reason: check.reason },
            updatedSelections: voided.updatedSelections
          }
        });
      }
    }
    let resolutionResult;
    try {
      resolutionResult = resolveBet(betConfig, gameData, sportConfig);
    } catch (error: any) {
      logger.error('Error during bet resolution', { error, betId, betType: bet.betType });
      return res.status(500).json({
        success: false,
        error: { 
          message: `Error during pick resolution: ${error.message || 'Unknown error'}`,
          code: 'RESOLUTION_ERROR',
          details: error.message
        }
      });
    }

    // Check if bet resolution failed
    if (!resolutionResult.resolved) {
      logger.warn('Bet resolution failed', { betId, reason: resolutionResult.reason });
      return res.status(400).json({
        success: false,
        error: { 
          message: resolutionResult.reason || 'Pick cannot be resolved at this time',
          code: 'RESOLUTION_FAILED',
          details: resolutionResult
        }
      });
    }

    // Save the result on the bet and on every pick, together
    const saved = await settleBet(prisma, betId, betConfig, resolutionResult);
    if (!saved) {
      return res.status(400).json({
        success: false,
        error: { message: 'Pick was already resolved', code: 'ALREADY_RESOLVED' }
      });
    }
    const { bet: updatedBet, updatedSelections } = saved;
    await applySettledResults(prisma);

    logger.info('Bet resolved successfully', {
      betId,
      outcome: resolutionResult.outcome,
      updatedSelections
    });

    res.json({
      success: true,
      data: {
        bet: updatedBet,
        resolution: resolutionResult,
        updatedSelections
      }
    });
  } catch (error: any) {
    logger.error('Error resolving bet', { error, betId: req.params.betId });
    res.status(500).json({
      success: false,
      error: { message: error.message || 'Failed to resolve pick', code: 'SERVER_ERROR' }
    });
  }
});

const refuse = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ success: false, error: { message, code } });

/** Reads and checks what "Enter result" and "Correct" have in common. Answers the request itself if it is wrong. */
async function readHandEntry(req: Request, res: Response) {
  const { result } = req.body;
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason || reason.length > 500) {
    refuse(res, 400, 'VALIDATION_ERROR', 'A reason of at most 500 characters is required');
    return null;
  }
  const bet = await prisma.bet.findUnique({ where: { id: req.params.betId }, include: { game: true } });
  if (!bet) {
    refuse(res, 404, 'NOT_FOUND', 'Pick not found');
    return null;
  }
  const allowed = handResultsFor(bet.betType);
  if (!allowed.includes(result)) {
    refuse(res, 400, 'VALIDATION_ERROR', `result must be one of: ${allowed.join(', ')}`);
    return null;
  }
  const admin = await prisma.user.findUniqueOrThrow({
    where: { id: req.session.userId },
    select: { id: true, username: true }
  });
  return { bet, entry: { result: result as HandResult, reason, admin } };
}

/**
 * @swagger
 * /api/admin/bets/{betId}/settle-by-hand:
 *   post:
 *     summary: Enter a result, a push or a void for an unsettled bet, with the reason
 *     tags: [Admin]
 */
router.post('/:betId/settle-by-hand', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const read = await readHandEntry(req, res);
    if (!read) return;
    const { bet, entry } = read;
    if (bet.outcome !== 'pending') {
      return refuse(res, 400, 'ALREADY_RESOLVED', `Pick is already resolved with outcome: ${bet.outcome}`);
    }
    const now = new Date();
    const problem = findHandResultProblem(bet.game, entry.result, now);
    if (problem) return refuse(res, 400, 'TOO_EARLY', problem);

    const saved = await settleByHand(prisma, bet, entry, now);
    if (!saved) return refuse(res, 400, 'ALREADY_RESOLVED', 'Pick was already resolved');
    await applySettledResults(prisma);

    logger.info('Bet settled by hand', { betId: bet.id, result: entry.result, reason: entry.reason, adminId: entry.admin.id, updatedSelections: saved.updatedSelections });
    res.json({ success: true, data: saved });
  } catch (error: any) {
    logger.error('Error settling bet by hand', { error, betId: req.params.betId });
    refuse(res, 500, 'SERVER_ERROR', error.message || 'Failed to settle pick');
  }
});

/**
 * @swagger
 * /api/admin/bets/{betId}/correct:
 *   post:
 *     summary: Change the result of a settled bet, with the reason, and recount everyone who picked it
 *     tags: [Admin]
 */
router.post('/:betId/correct', requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'), async (req: Request, res: Response) => {
  try {
    const read = await readHandEntry(req, res);
    if (!read) return;
    const { bet, entry } = read;
    if (bet.outcome === 'pending') return refuse(res, 400, 'NOT_SETTLED', 'This pick is not settled yet');
    // The same limits as for a new result: a bet voided during the game has to wait for its end
    const problem = findHandResultProblem(bet.game, entry.result, new Date());
    if (problem) return refuse(res, 400, 'TOO_EARLY', problem);

    const saved = await correctResult(prisma, bet.id, entry);
    if (!saved) return refuse(res, 400, 'SAME_RESULT', 'The pick already has this result');

    logger.info('Settled bet corrected', { betId: bet.id, result: entry.result, reason: entry.reason, adminId: entry.admin.id, players: saved.players });
    res.json({ success: true, data: saved });
  } catch (error: any) {
    logger.error('Error correcting bet', { error, betId: req.params.betId });
    refuse(res, 500, 'SERVER_ERROR', error.message || 'Failed to correct pick');
  }
});

export default router;
