/** Reads the leaderboards straight from the players' streaks, so they are never behind. */
import type { PrismaClient } from '@prisma/client';
import type { Leaderboard, LeaderboardEntry, LeaderboardName } from '@shared/types';
import { HOT_HAND_HOURS, longestFromZero, periodStart, rankPlayers, streakGrowth } from './leaderboardRules';
import { eventDetails, toEvents } from './streak.service';

export const LEADERBOARD_SIZE = 50;

const STORED = {
  'current-streak': 'currentStreak',
  'longest-streak': 'longestStreak',
  'total-points': 'totalPointsEarned',
} as const;

export async function getLeaderboard(
  prisma: PrismaClient,
  board: LeaderboardName,
  viewerId?: string,
  now: Date = new Date()
): Promise<Leaderboard> {
  switch (board) {
    case 'current-streak':
    case 'longest-streak':
    case 'total-points':
      return { board, ...(await storedBoard(prisma, STORED[board], viewerId)) };
    case 'hot-hand': {
      const since = new Date(now.getTime() - HOT_HAND_HOURS * 60 * 60 * 1000);
      const players = (await eventsSince(prisma, since)).map(({ id, username, isBot, events }) => {
        const gained = streakGrowth(events[0].row.oldStreak, events);
        return { id, username, isBot, gained, value: Math.round((gained / HOT_HAND_HOURS) * 100) / 100 };
      });
      return { board, ...toBoard(players, viewerId) };
    }
    case 'monthly':
    case 'weekly': {
      const start = periodStart(board, now);
      const players = (await eventsSince(prisma, start)).map(({ id, username, isBot, events }) => ({
        id,
        username,
        isBot,
        value: longestFromZero(events),
      }));
      return { board, ...toBoard(players, viewerId), periodStart: start.toISOString() };
    }
  }
}

interface Player {
  id: string;
  username: string;
  isBot: boolean;
  value: number;
  gained?: number;
}

/** The one place a player becomes a public entry: the id stays behind. */
function toEntry({ id, ...entry }: Player & { rank: number }, viewerId?: string): LeaderboardEntry {
  return { ...entry, isYou: id === viewerId };
}

function toBoard(players: Player[], viewerId?: string): Pick<Leaderboard, 'entries' | 'you'> {
  const ranked = rankPlayers(players);
  const viewer = ranked.find((player) => player.id === viewerId);
  return {
    entries: ranked.slice(0, LEADERBOARD_SIZE).map((player) => toEntry(player, viewerId)),
    you: viewer ? toEntry(viewer, viewerId) : null,
  };
}

/** A board that ranks a number kept on the player, so only the top has to be read. */
async function storedBoard(
  prisma: PrismaClient,
  field: (typeof STORED)[keyof typeof STORED],
  viewerId?: string
): Promise<Pick<Leaderboard, 'entries' | 'you'>> {
  const select = { id: true, username: true, isBot: true, [field]: true } as { id: true; username: true; isBot: true };
  const toPlayer = (user: { id: string; username: string; isBot: boolean }): Player => ({
    id: user.id,
    username: user.username,
    isBot: user.isBot,
    value: (user as Record<string, any>)[field],
  });

  const top = await prisma.user.findMany({
    where: { [field]: { gt: 0 } },
    orderBy: [{ [field]: 'desc' }, { username: 'asc' }],
    take: LEADERBOARD_SIZE,
    select,
  });
  const board = toBoard(top.map(toPlayer), viewerId);
  if (board.you || !viewerId) return board;

  const user = await prisma.user.findUnique({ where: { id: viewerId }, select });
  if (!user || toPlayer(user).value <= 0) return board;
  const viewer = toPlayer(user);
  const ahead = await prisma.user.count({ where: { [field]: { gt: viewer.value } } });
  return { ...board, you: toEntry({ ...viewer, rank: ahead + 1 }, viewerId) };
}

/** Every player with results since then, each with those results in order. */
async function eventsSince(prisma: PrismaClient, since: Date) {
  const rows = await prisma.streakHistory.findMany({
    where: { eventTime: { gte: since } },
    include: { ...eventDetails, user: { select: { username: true, isBot: true } } },
  });
  const byPlayer = new Map<string, typeof rows>();
  for (const row of rows) {
    const own = byPlayer.get(row.userId);
    if (own) own.push(row);
    else byPlayer.set(row.userId, [row]);
  }
  return [...byPlayer].map(([id, own]) => ({ id, ...own[0].user, events: toEvents(own) }));
}
