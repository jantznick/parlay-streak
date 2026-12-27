import dotenv from 'dotenv';
dotenv.config();

import httpServer from './app';
import { logger } from './utils/logger';
import prisma from './config/database';
import { FeatureFlags } from './middleware/featureFlags';
import { sportsData } from './services/sportsData';
import { startAutoSettle } from './services/autoSettle.service';
import { startDailyBets } from './services/dailyBets/dailyBets.service';

const PORT = process.env.PORT || 3001;
const AUTO_SETTLE_INTERVAL_MS = 5 * 60 * 1000;
const DAILY_BETS_CHECK_INTERVAL_MS = 15 * 60 * 1000;

httpServer.listen(PORT, () => {
  logger.info(`🚀 Server running on port ${PORT}`);
  logger.info(`📚 API Docs: http://localhost:${PORT}/api-docs`);
  logger.info(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);

  if (FeatureFlags.AUTO_SETTLE) {
    startAutoSettle(prisma, sportsData, AUTO_SETTLE_INTERVAL_MS);
    logger.info('Automatic settling of NBA bets is on');
  }
  if (FeatureFlags.DAILY_BETS) {
    startDailyBets(prisma, sportsData, DAILY_BETS_CHECK_INTERVAL_MS);
    logger.info('Making daily bets is on');
  }
});

