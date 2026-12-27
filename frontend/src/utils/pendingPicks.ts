/**
 * Picks a visitor made before signing in. They wait in this browser only, and are saved to the account at the
 * next sign-in, if the game has not started by then.
 */
import { api } from '../services/api';

const KEY = 'parlay-streak:pending-picks';

export interface PendingPick {
  betId: string;
  side: string;
  /** "Boston Celtics -6.5" */
  label: string;
  question: string;
  startTime: string;
}

export function readPendingPicks(): PendingPick[] {
  try {
    const picks = JSON.parse(localStorage.getItem(KEY) || '[]') as PendingPick[];
    return picks.filter((pick) => new Date(pick.startTime) > new Date());
  } catch {
    return [];
  }
}

export function storePendingPicks(picks: PendingPick[]): void {
  try {
    if (picks.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(picks));
  } catch {
    // Private windows can refuse storage; the picks then last as long as the page
  }
}

export interface SavedPicks {
  saved: PendingPick[];
  failed: Array<{ pick: PendingPick; reason: string }>;
}

/** Save the waiting picks to the signed-in account. Each is tried once, so none can be saved twice. */
export async function savePendingPicks(): Promise<SavedPicks> {
  const picks = readPendingPicks();
  storePendingPicks([]);
  const result: SavedPicks = { saved: [], failed: [] };
  for (const pick of picks) {
    try {
      await api.selectBet(pick.betId, pick.side);
      result.saved.push(pick);
    } catch (error: any) {
      result.failed.push({ pick, reason: error.code === 'NOT_FOUND' ? 'This bet has changed since you picked it.' : error.message });
    }
  }
  return result;
}
