import { Router, Request, Response, NextFunction } from 'express';
import type { DailyBetsOverview, DailyBetsRunSummary } from '@shared/types';
import prisma from '../../config/database';
import { requireAuth } from '../../middleware/auth';
import { requireAdmin } from '../../middleware/admin';
import { FeatureFlags, requireFeature } from '../../middleware/featureFlags';
import { DAYS_AHEAD, isRunning, startRun } from '../../services/dailyBets/dailyBets.service';
import { addDays, daysBetween, easternDay } from '../../services/dailyBets/easternDay';
import { sportsData } from '../../services/sportsData';

const router = Router();
router.use(requireAuth, requireAdmin, requireFeature('ADMIN_BET_MANAGEMENT'));

/**
 * @swagger
 * /api/admin/daily-bets:
 *   get:
 *     summary: How many bets each coming day has, and how the last run went
 *     tags: [Admin]
 */
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const now = new Date();
    const today = easternDay(now);
    const [games, last, running] = await Promise.all([
      prisma.game.findMany({
        where: { startTime: { gt: now }, status: 'scheduled' },
        select: { startTime: true, bets: { where: { outcome: 'pending', closedReason: null }, select: { id: true } } },
      }),
      prisma.dailyBetsRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: 'desc' } }),
      isRunning(prisma, now),
    ]);
    const data: DailyBetsOverview = {
      automatic: FeatureFlags.DAILY_BETS,
      running,
      lastRun: last && { finishedAt: last.finishedAt!.toISOString(), ok: last.ok, summary: last.summary as unknown as DailyBetsRunSummary },
      days: daysBetween(today, addDays(today, DAYS_AHEAD - 1)).map((day) => {
        const own = games.filter((game) => easternDay(game.startTime) === day);
        return { day, games: own.length, bets: own.reduce((sum, game) => sum + game.bets.length, 0) };
      }),
    };
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /api/admin/daily-bets/run:
 *   post:
 *     summary: Make the coming days' bets now instead of at the next planned time. Answers at once; the run takes minutes.
 *     tags: [Admin]
 */
router.post('/run', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const started = await startRun(prisma, sportsData);
    res.status(started ? 202 : 409).json(
      started
        ? { success: true, data: { running: true } }
        : { success: false, error: { message: 'The picks are being made right now', code: 'ALREADY_RUNNING' } }
    );
  } catch (error) {
    next(error);
  }
});

export default router;
