/**
 * The published parlay and streak rules (public/company/gameplay.html) as pure functions.
 */
import { calculateParlayValue } from '@shared/utils/parlay';

export type ParlayResult =
  | { status: 'open' }
  | { status: 'won' | 'lost'; value: number }
  | { status: 'void' };

/**
 * A parlay finishes when every leg is settled. Voided legs (postponed games) and pushes do
 * not count: the parlay is worth what its remaining legs are worth, and with none left it is void.
 */
export function evaluateParlay(legOutcomes: Array<string | null>): ParlayResult {
  if (legOutcomes.length === 0 || legOutcomes.some((outcome) => outcome === null)) return { status: 'open' };

  const counted = legOutcomes.filter((outcome) => outcome === 'win' || outcome === 'loss');
  if (counted.length === 0) return { status: 'void' };
  return {
    status: counted.includes('loss') ? 'lost' : 'won',
    value: calculateParlayValue(counted.length),
  };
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
