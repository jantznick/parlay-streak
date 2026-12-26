/**
 * What each published leaderboard (public/company/gameplay.html) ranks, as pure functions.
 * Where the rules are silent, the choices are in README.md under Leaderboards.
 */
import { replayStreak, type StreakEvent } from './streakRules';

export const HOT_HAND_HOURS = 24;

/** Competitions start at midnight here, like the US game days they follow. */
const TIME_ZONE = 'America/New_York';
const zoneFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
});

function zoneParts(time: Date) {
  const parts = Object.fromEntries(zoneFormat.formatToParts(time).map((part) => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour };
}

/** The 1st of this month, or this week's Monday, at midnight US Eastern. */
export function periodStart(period: 'monthly' | 'weekly', now: Date): Date {
  const { year, month, day } = zoneParts(now);
  const daysSinceMonday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  const firstDay = period === 'monthly' ? 1 : day - daysSinceMonday;
  // Midnight there is 4:00 UTC in summer and 5:00 UTC in winter
  const summer = new Date(Date.UTC(year, month - 1, firstDay, 4));
  return zoneParts(summer).hour === 0 ? summer : new Date(Date.UTC(year, month - 1, firstDay, 5));
}

/** The longest streak these events build when everyone starts from 0. */
export function longestFromZero(events: StreakEvent[]): number {
  return replayStreak(0, events).highest;
}

/**
 * How much the streak has grown over these events. A lost streak is gone, so after a loss
 * growth counts from 0. `events` must be in order; `opening` is the streak before the first.
 */
export function streakGrowth(opening: number, events: StreakEvent[]): number {
  const lost = events.some((event) => event.change.type === 'reset');
  return replayStreak(opening, events).current - (lost ? 0 : opening);
}

/** Highest first, players without points left out, the same value sharing a rank (1, 1, 3). */
export function rankPlayers<T extends { username: string; value: number }>(players: T[]): Array<T & { rank: number }> {
  const sorted = players
    .filter((player) => player.value > 0)
    .sort((a, b) => b.value - a.value || a.username.localeCompare(b.username));
  let rank = 0;
  return sorted.map((player, i) => {
    if (i === 0 || player.value !== sorted[i - 1].value) rank = i + 1;
    return { ...player, rank };
  });
}
