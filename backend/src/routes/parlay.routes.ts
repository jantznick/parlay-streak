import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger';
import { requireAuth } from '../middleware/auth';
import { requireFeature } from '../middleware/featureFlags';
import { parseDateAndTimezone, getUTCDateRange } from '../utils/dateUtils';
import {
  validateUserAuthenticated,
  validateParlayOwnership,
  validateParlayNotLocked,
  validateExistingSelection,
  validateNewBet,
  validateParlayNotFull,
  hasGameStarted
} from '../utils/parlayValidation';
import {
  getParlayWithSelections,
  formatParlayResponse,
  addInsuranceToParlay
} from '../utils/parlayHelpers';
import { calculateParlayValue } from '@shared/utils/parlay';
import { putInParlay, turnIntoSingle, type ParlayPick } from '../services/picks.service';
import { ParlayLockingService } from '../services/parlayLocking.service';
import { cancelInsurance } from '../services/streak.service';

const router = Router();
const prisma = new PrismaClient();

/**
 * Validate selectedSide matches bet type
 */
function validateSelectedSide(betType: string, selectedSide: string): boolean {
  if (betType === 'COMPARISON') {
    return selectedSide === 'participant_1' || selectedSide === 'participant_2';
  } else if (betType === 'THRESHOLD') {
    return selectedSide === 'over' || selectedSide === 'under';
  } else if (betType === 'EVENT') {
    return selectedSide === 'yes' || selectedSide === 'no';
  }
  return false;
}

/** The pick a request asks for, once it has been checked that it can still be made */
async function checkPick(body: any, userId: string): Promise<ParlayPick> {
  const { betId, selectedSide, existingSelectionId } = body;
  if (existingSelectionId) {
    const selection = await prisma.userBetSelection.findUnique({
      where: { id: existingSelectionId },
      include: { bet: { include: { game: true } } }
    });
    validateExistingSelection(selection, userId);
    return { existingSelectionId };
  }
  const bet = await prisma.bet.findUnique({ where: { id: betId }, include: { game: true } });
  validateNewBet(bet, selectedSide, validateSelectedSide);
  return { betId, selectedSide };
}

/**
 * POST /api/parlays/start
 * Start a new parlay from a bet selection
 */
router.post('/start', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { betId, selectedSide, existingSelectionId } = req.body;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    // Validate required fields
    if (!betId && !existingSelectionId) {
      return res.status(400).json({
        success: false,
        error: { message: 'Either betId or existingSelectionId is required', code: 'VALIDATION_ERROR' }
      });
    }

    if (existingSelectionId && !selectedSide) {
      // If using existing selection, we don't need selectedSide
    } else if (!selectedSide) {
      return res.status(400).json({
        success: false,
        error: { message: 'selectedSide is required when creating new selection', code: 'VALIDATION_ERROR' }
      });
    }

    const pick = await checkPick(req.body, userId!);

    const parlay = await prisma.$transaction(async (tx) => {
      const created = await tx.parlay.create({
        data: { userId: userId!, betCount: 1, parlayValue: 0, status: 'building' } // No value until 2+ bets
      });
      await putInParlay(tx, userId!, created.id, pick);
      return created;
    });

    // Get parlay with selections
    const parlayWithSelections = await getParlayWithSelections(prisma, parlay.id);

    if (!parlayWithSelections) {
      throw new Error('Failed to fetch created parlay');
    }

    logger.info('Parlay created', {
      userId,
      parlayId: parlay.id
    });

    res.json({
      success: true,
      data: {
        parlay: formatParlayResponse(parlayWithSelections, true, false) // Don't include selection status for POST /start
      }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error creating parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * POST /api/parlays/:parlayId/add-selection
 * Add a bet selection to an existing parlay
 */
router.post('/:parlayId/add-selection', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId } = req.params;
    const { betId, selectedSide, existingSelectionId } = req.body;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    // Get parlay
    const parlay = await getParlayWithSelections(prisma, parlayId);

    validateParlayOwnership(parlay, userId!);
    validateParlayNotLocked(parlay);
    validateParlayNotFull(parlay);

    if (!existingSelectionId && (!betId || !selectedSide)) {
      return res.status(400).json({
        success: false,
        error: { message: 'betId and selectedSide are required', code: 'VALIDATION_ERROR' }
      });
    }

    const selection = await putInParlay(prisma, userId!, parlayId, await checkPick(req.body, userId!));

    // The insurance price depends on the number of bets, so it is taken off and can be bought again
    await cancelInsurance(prisma, parlayId, userId!);

    // Update parlay betCount and parlayValue
    const newBetCount = await prisma.userBetSelection.count({ where: { parlayId } });
    const newParlayValue = calculateParlayValue(newBetCount);

    await prisma.parlay.update({
      where: { id: parlayId },
      data: {
        betCount: newBetCount,
        parlayValue: newParlayValue
      }
    });

    // Get updated parlay with selections
    const updatedParlay = await getParlayWithSelections(prisma, parlayId);

    if (!updatedParlay) {
      throw new Error('Failed to fetch updated parlay');
    }

    logger.info('Selection added to parlay', {
      userId,
      parlayId,
      selectionId: selection.id
    });

    res.json({
      success: true,
      data: {
        parlay: formatParlayResponse(updatedParlay, true, false) // Don't include selection status for POST /:parlayId/add-selection
      }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error adding selection to parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * DELETE /api/parlays/:parlayId/selections/:selectionId
 * Remove a selection from a parlay
 */
router.delete('/:parlayId/selections/:selectionId', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId, selectionId } = req.params;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    // Get parlay
    const parlay = await getParlayWithSelections(prisma, parlayId);

    validateParlayOwnership(parlay, userId!);
    validateParlayNotLocked(parlay);

    // Get selection
    const selection = await prisma.userBetSelection.findUnique({
      where: { id: selectionId }
    });

    if (!selection) {
      return res.status(404).json({
        success: false,
        error: { message: 'Selection not found', code: 'NOT_FOUND' }
      });
    }

    if (selection.parlayId !== parlayId) {
      return res.status(400).json({
        success: false,
        error: { message: 'Selection does not belong to this parlay', code: 'VALIDATION_ERROR' }
      });
    }

    // The insurance price depends on the number of bets, so it is taken off and can be bought again
    await cancelInsurance(prisma, parlayId, userId!);

    // Delete the selection (remove the bet entirely)
    await prisma.userBetSelection.delete({
      where: { id: selectionId }
    });

    // Update parlay betCount and parlayValue
    const newBetCount = parlay.selections.length - 1;
    const newParlayValue = calculateParlayValue(newBetCount);

    if (newBetCount === 0) {
      // Delete parlay if no bets left
      await prisma.parlay.delete({
        where: { id: parlayId }
      });

      logger.info('Parlay deleted (no bets left)', {
        userId,
        parlayId
      });

      return res.json({
        success: true,
        data: { message: 'Parlay deleted (no picks remaining)' }
      });
    } else if (newBetCount === 1) {
      // If only 1 bet is left it is a single bet again
      await prisma.$transaction((tx) => turnIntoSingle(tx, parlayId));

      logger.info('Parlay deleted (converted to single bet)', {
        userId,
        parlayId
      });

      return res.json({
        success: true,
        data: { message: 'Parlay deleted (converted to single pick)' }
      });
    } else {
      // Update parlay
      await prisma.parlay.update({
        where: { id: parlayId },
        data: {
          betCount: newBetCount,
          parlayValue: newParlayValue
        }
      });
    }

    // Get updated parlay (if it still exists)
    let updatedParlay = null;
    if (newBetCount > 1) {
      updatedParlay = await getParlayWithSelections(prisma, parlayId);
    }

    logger.info('Selection removed from parlay', {
      userId,
      parlayId,
      selectionId
    });

    if (updatedParlay) {
      res.json({
        success: true,
        data: {
          parlay: formatParlayResponse(updatedParlay, true, false) // Don't include selection status for DELETE /:parlayId/selections/:selectionId
        }
      });
    } else {
      // Parlay was deleted (converted to single bet or no bets left)
      res.json({
        success: true,
        data: { message: newBetCount === 0 ? 'Parlay deleted (no picks remaining)' : 'Parlay deleted (converted to single pick)' }
      });
    }
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error removing selection from parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * GET /api/parlays
 * Get user's parlays
 */
router.get('/', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const userId = req.session.userId;
    const { status, includeSelections } = req.query;
    const { date, timezoneOffset } = parseDateAndTimezone(req);

    validateUserAuthenticated(userId);

    const where: any = { userId };
    
    // When date is provided, always return all statuses (consistent with bets endpoint)
    // This allows viewing historical parlays regardless of status
    // If no date is provided and status is specified, allow filtering (for other use cases)
    if (!date && status) {
      where.status = status;
    }
    // When date is provided (or no status filter), return all statuses:
    // 'building', 'locked', 'pending', 'won', 'lost', 'resolution_failed'
    // This is consistent with the bets endpoint which returns all statuses when date is provided

    const include: any = includeSelections === 'false' ? false : {
      selections: {
        include: {
          bet: {
            include: {
              game: true
            }
          }
        }
      }
    };

    let parlays = await prisma.parlay.findMany({
      where,
      include,
      orderBy: { createdAt: 'desc' }
    });

    // If date is provided, filter parlays to only those with games on that date
    if (date && typeof date === 'string') {
      // Convert user's local date + timezone to UTC date range
      const { start: dateStart, end: dateEnd } = getUTCDateRange(date, timezoneOffset);

      // Filter parlays to only those where at least one game starts on the selected date
      parlays = parlays.filter(parlay => {
        if (!parlay.selections || parlay.selections.length === 0) return false;
        return parlay.selections.some(selection => {
          const gameStartTime = new Date(selection.bet.game.startTime);
          return gameStartTime >= dateStart && gameStartTime < dateEnd;
        });
      });
    }

    res.json({
      success: true,
      data: {
        parlays: parlays.map(parlay => formatParlayResponse(parlay, includeSelections !== 'false'))
      }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error fetching parlays', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * GET /api/parlays/:parlayId
 * Get a specific parlay
 */
router.get('/:parlayId', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId } = req.params;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    const parlay = await getParlayWithSelections(prisma, parlayId);

    validateParlayOwnership(parlay, userId!);

    res.json({
      success: true,
      data: {
        parlay: formatParlayResponse(parlay, true, true) // Include selection status for GET /:parlayId
      }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error fetching parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * PATCH /api/parlays/:parlayId
 * Update a parlay (currently only for insurance toggle)
 */
router.patch('/:parlayId', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId } = req.params;
    const { insured } = req.body;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    if (typeof insured !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: { message: 'insured must be a boolean', code: 'VALIDATION_ERROR' }
      });
    }

    // Get parlay
    const parlay = await getParlayWithSelections(prisma, parlayId);

    validateParlayOwnership(parlay, userId!);
    validateParlayNotLocked(parlay);

    // Check if any games have started
    const anyGameStarted = parlay.selections.some(s => hasGameStarted(s.bet.game));
    if (anyGameStarted) {
      return res.status(400).json({
        success: false,
        error: { message: 'Cannot modify parlay with games that have started', code: 'GAME_STARTED' }
      });
    }

    // Handle insurance toggle
    if (insured && !parlay.insured) {
      await addInsuranceToParlay(prisma, parlay);
      logger.info('Insurance added to parlay', {
        userId,
        parlayId,
        insuranceCost: parlay.insuranceCost
      });
    } else if (!insured && parlay.insured) {
      await cancelInsurance(prisma, parlayId, userId!);
      logger.info('Insurance removed from parlay', {
        userId,
        parlayId,
        refundAmount: parlay.insuranceCost
      });
    }

    // Get updated parlay
    const updatedParlay = await getParlayWithSelections(prisma, parlayId);

    if (!updatedParlay) {
      throw new Error('Failed to fetch updated parlay');
    }

    res.json({
      success: true,
      data: {
        parlay: formatParlayResponse(updatedParlay, true, false) // Don't include selection status for PATCH /:parlayId
      }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error updating parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * POST /api/parlays/:parlayId/lock
 * Lock a parlay by hand, before its first game does
 */
router.post('/:parlayId/lock', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId } = req.params;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);
    const parlay = await getParlayWithSelections(prisma, parlayId);
    validateParlayOwnership(parlay, userId!);
    validateParlayNotLocked(parlay);
    if (parlay!.selections.length < 2) {
      return res.status(400).json({
        success: false,
        error: { message: 'Parlay must have at least 2 picks', code: 'VALIDATION_ERROR' }
      });
    }

    await ParlayLockingService.lockParlay(parlayId);
    const locked = await getParlayWithSelections(prisma, parlayId);
    res.json({ success: true, data: { parlay: formatParlayResponse(locked) } });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error locking parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * DELETE /api/parlays/:parlayId
 * Delete a parlay
 */
router.delete('/:parlayId', requireAuth, requireFeature('PUBLIC_BETS_VIEW'), async (req: Request, res: Response) => {
  try {
    const { parlayId } = req.params;
    const userId = req.session.userId;

    validateUserAuthenticated(userId);

    // Get parlay
    const parlay = await getParlayWithSelections(prisma, parlayId);

    validateParlayOwnership(parlay, userId!);
    validateParlayNotLocked(parlay);

    // Refund insurance if applicable
    await cancelInsurance(prisma, parlayId, userId!);

    await prisma.$transaction(async (tx) => {
      if (parlay!.selections.length === 1) return turnIntoSingle(tx, parlayId);
      // For multi-bet parlays, delete all selections (delete the bets entirely)
      await tx.userBetSelection.deleteMany({ where: { parlayId } });
      await tx.parlay.delete({ where: { id: parlayId } });
    });

    logger.info('Parlay deleted', {
      userId,
      parlayId
    });

    res.json({
      success: true,
      data: { message: 'Parlay deleted successfully' }
    });
  } catch (error: any) {
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        error: { message: error.message, code: error.code }
      });
    }
    logger.error('Error deleting parlay', { error: error.message, stack: error.stack });
    res.status(500).json({
      success: false,
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' }
    });
  }
});

export default router;

