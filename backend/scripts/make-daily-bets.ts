/** Make the coming days' bets once, without starting the server: npm run make-daily-bets */
import { PrismaClient } from '@prisma/client';
import { makeDailyBets } from '../src/services/dailyBets/dailyBets.service';
import { sportsData } from '../src/services/sportsData';

const prisma = new PrismaClient();

makeDailyBets(prisma, sportsData)
  .then((summary) => console.log(JSON.stringify(summary, null, 2)))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
