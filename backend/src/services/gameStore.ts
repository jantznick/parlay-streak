import type { Game, PrismaClient } from '@prisma/client';
import type { ApiSportsGame } from '../interfaces';

/** Save a game from the sports data source, or bring the saved one up to date. Its bets are left alone. */
export async function saveGame(prisma: PrismaClient, game: ApiSportsGame): Promise<Game> {
  const data = {
    sport: game.sport,
    homeTeam: game.teams.home.displayName,
    awayTeam: game.teams.away.displayName,
    startTime: new Date(game.timestamp * 1000),
    status: game.status,
    homeScore: game.scores.home,
    awayScore: game.scores.away,
    metadata: { apiData: game, league: game.league } as any,
  };
  return prisma.game.upsert({
    where: { externalId: game.externalId },
    update: { ...data, updatedAt: new Date() },
    create: { ...data, externalId: game.externalId },
  });
}
