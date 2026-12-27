/**
 * The published parlay and streak rules (public/company/gameplay.html) as pure functions.
 */
import { calculateParlayValue } from '@shared/utils/parlay';

export interface Leg {
  /** null: not settled yet */
  outcome: string | null;
  /** When its result happened: the end of the game, quarter or half */
  time: Date;
}

export type ParlayResult =
  | { status: 'open' }
  | { status: 'won' | 'lost'; value: number; time: Date }
  | { status: 'void'; time: Date };

/**
 * A parlay is lost at its first miss, whatever else is still being played. It is won when every leg is settled.
 * Voided legs (postponed games) and pushes do not count: the parlay is worth what its remaining legs are worth,
 * and with none left it is void.
 */
export function evaluateParlay(legs: Leg[]): ParlayResult {
  const counted = legs.filter((leg) => leg.outcome !== 'void' && leg.outcome !== 'push');
  const value = calculateParlayValue(counted.length);
  const times = (some: Leg[]) => some.map((leg) => leg.time.getTime());

  const lost = counted.filter((leg) => leg.outcome === 'loss');
  if (lost.length > 0) return { status: 'lost', value, time: new Date(Math.min(...times(lost))) };
  if (legs.length === 0 || counted.some((leg) => leg.outcome === null)) return { status: 'open' };
  if (counted.length === 0) return { status: 'void', time: new Date(Math.max(...times(legs))) };
  return { status: 'won', value, time: new Date(Math.max(...times(counted))) };
}

export interface StreakEvent {
  id: string;
  time: Date;
  /** Settles the order of results at the same moment: the pick made first counts first. */
  pickedAt: Date;
  change: { type: 'add'; points: number } | { type: 'reset' } | { type: 'survive' } | { type: 'pay'; cost: number };
}

export function sortEvents<T extends StreakEvent>(events: T[]): T[] {
  return [...events].sort(
    (a, b) =>
      a.time.getTime() - b.time.getTime() ||
      a.pickedAt.getTime() - b.pickedAt.getTime() ||
      (a.id < b.id ? -1 : 1)
  );
}

/** Work out the streak before and after each event, in the order the events happened. */
export function replayStreak(opening: number, events: StreakEvent[]) {
  let streak = opening;
  const steps = sortEvents(events).map(({ id, change }) => {
    const before = streak;
    if (change.type === 'add') streak += change.points;
    else if (change.type === 'reset') streak = 0;
    else if (change.type === 'pay') streak = Math.max(0, streak - change.cost);
    return { id, before, after: streak };
  });
  return { steps, current: streak, highest: Math.max(opening, ...steps.map((step) => step.after)) };
}
