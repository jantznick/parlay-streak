/** The few real, open bets the home page shows to visitors who are not signed in. */
import type { PrismaClient } from '@prisma/client';
import type { SampleGame } from '@shared/types';
import { getBetSideLabels } from '@shared/utils/betSides';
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
  if (first === 'matchup') return (bet.autoKey ?? '').split(':')[1];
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
    .map((game) => ({
      id: game.id,
      sport: game.sport,
      homeTeam: game.homeTeam,
      awayTeam: game.awayTeam,
      startTime: game.startTime.toISOString(),
      openBets: game.bets.length,
      bets: chosen.get(game.id)!.map((bet) => {
        const { side1, side2 } = getBetSideLabels(bet, game);
        return { id: bet.id, displayText: bet.displayText, priority: bet.priority, sides: [side1, side2] };
      }),
    }));
}
