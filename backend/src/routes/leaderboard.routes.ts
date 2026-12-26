import { Router, Request, Response, NextFunction } from 'express';
import { LEADERBOARDS, type LeaderboardName } from '@shared/types';
import prisma from '../config/database';
import { requireFeature } from '../middleware/featureFlags';
import { getLeaderboard } from '../services/leaderboard.service';

const router = Router();

/**
 * @swagger
 * /api/leaderboards/{board}:
 *   get:
 *     summary: Get a leaderboard (open to everyone; signed-in players also get their own place)
 *     tags: [Leaderboards]
 *     parameters:
 *       - in: path
 *         name: board
 *         required: true
 *         schema:
 *           type: string
 *           enum: [current-streak, longest-streak, hot-hand, total-points, monthly, weekly]
 *     responses:
 *       200:
 *         description: The top players
 *       404:
 *         description: No such leaderboard
 */
router.get('/:board', requireFeature('PUBLIC_LEADERBOARDS'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const board = req.params.board as LeaderboardName;
    if (!LEADERBOARDS.includes(board)) {
      return res.status(404).json({ success: false, error: { message: 'No such leaderboard', code: 'NOT_FOUND' } });
    }
    res.json({ success: true, data: await getLeaderboard(prisma, board, req.session.userId) });
  } catch (error) {
    next(error);
  }
});

export default router;
