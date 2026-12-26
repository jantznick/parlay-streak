import dotenv from 'dotenv';
dotenv.config();

import httpServer from './app';
import { logger } from './utils/logger';
import prisma from './config/database';
import { FeatureFlags } from './middleware/featureFlags';
import { ApiSportsService } from './services/apiSports.service';
import { startAutoSettle } from './services/autoSettle.service';

const PORT = process.env.PORT || 3001;
const AUTO_SETTLE_INTERVAL_MS = 5 * 60 * 1000;

httpServer.listen(PORT, () => {
  logger.info(`🚀 Server running on port ${PORT}`);
  logger.info(`📚 API Docs: http://localhost:${PORT}/api-docs`);
  logger.info(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);

  if (FeatureFlags.AUTO_SETTLE) {
    startAutoSettle(prisma, new ApiSportsService(), AUTO_SETTLE_INTERVAL_MS);
    logger.info('Automatic settling of simple NBA bets is on');
  }
});

