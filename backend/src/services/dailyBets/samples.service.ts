/** The few real, open bets the home page shows to visitors who are not signed in. */
import type { PrismaClient } from '@prisma/client';
import type { SampleGame } from '@shared/types';
import { easternDay } from './easternDay';

export const SAMPLE_BETS = 4;

/** Bets that can still be picked now */
export const openBets = (now: Date) => ({
  outcome: 'pending',
  closedReason: null,
  OR: [{ visibleFrom: null }, { visibleFrom: { lte: now } }],
});

/** "player:123:rebounds" and "winner" are kinds; two samples of one kind are avoided */
function kindOf(bet: { autoKey: string | null; betType: string; config: any }): string {
  const [first, , stat] = (bet.autoKey ?? bet.betType).split(':');
  return first === 'player' ? stat : first;
}

/**
 * Bets of the next day that still has open ones, today included: one per game, as different from each other
 * as possible. Only when that day has fewer games than bets needed, a second one of the same game.
 */
export async function getSampleGames(prisma: PrismaClient, now: Date = new Date()): Promise<SampleGame[]> {
  const where = { status: 'scheduled', startTime: { gt: now }, bets: { some: openBets(now) } };
  const next = await prisma.game.findFirst({ where, orderBy: { startTime: 'asc' }, select: { startTime: true } });
  if (!next) return [];

  const day = easternDay(next.startTime);
  const games = (
    await prisma.game.findMany({
      where: { ...where, startTime: { gte: next.startTime, lt: new Date(next.startTime.getTime() + 24 * 60 * 60 * 1000) } },
      include: { bets: { where: openBets(now), orderBy: { priority: 'asc' } } },
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
    })
  ).filter((game) => easternDay(game.startTime) === day);

  const chosen = new Map<string, (typeof games)[number]['bets']>();
  const kinds = new Set<string>();
  let count = 0;
  while (count < SAMPLE_BETS) {
    const before = count;
    for (const game of games) {
      if (count === SAMPLE_BETS) break;
      const own = chosen.get(game.id) || [];
      const left = game.bets.filter((bet) => !own.includes(bet));
      const bet = left.find((b) => !kinds.has(kindOf(b))) ?? left[0];
      if (!bet) continue;
      chosen.set(game.id, [...own, bet]);
      kinds.add(kindOf(bet));
      count++;
    }
    if (count === before) break;
  }

  return games
    .filter((game) => chosen.has(game.id))
    .map((game) => {
      const teams = (game.metadata as any)?.apiData?.teams;
      return {
        id: game.id,
        sport: game.sport,
        homeTeam: game.homeTeam,
        awayTeam: game.awayTeam,
        startTime: game.startTime.toISOString(),
        status: game.status,
        // The part of the saved game that tells which side is which team
        metadata: { apiData: { teams: { home: { id: teams?.home?.id }, away: { id: teams?.away?.id } } } },
        bets: chosen.get(game.id)!.map((bet) => ({
          id: bet.id, betType: bet.betType, displayText: bet.displayText, config: bet.config, priority: bet.priority,
          hint: bet.hint, level: bet.level,
        })),
      };
    });
}
