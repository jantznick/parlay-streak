import { Router, Request, Response, NextFunction } from 'express';
import prisma from '../../config/database';
import { requireAuth } from '../../middleware/auth';
import { requireAdmin } from '../../middleware/admin';
import { logger } from '../../utils/logger';

const router = Router();

/**
 * @swagger
 * /api/admin/players/{username}/bot:
 *   put:
 *     summary: Mark a house player as a bot, or take the mark off. Bots are shown as bots on every leaderboard.
 *     tags: [Admin]
 */
router.put('/:username/bot', requireAuth, requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { isBot } = req.body;
    if (typeof isBot !== 'boolean') {
      return res.status(400).json({ success: false, error: { message: 'isBot must be true or false', code: 'VALIDATION_ERROR' } });
    }
    const { count } = await prisma.user.updateMany({ where: { username: req.params.username }, data: { isBot } });
    if (count === 0) {
      return res.status(404).json({ success: false, error: { message: 'No such player', code: 'NOT_FOUND' } });
    }
    logger.info('Bot mark changed', { username: req.params.username, isBot, adminId: req.session.userId });
    res.json({ success: true, data: { username: req.params.username, isBot } });
  } catch (error) {
    next(error);
  }
});

export default router;
