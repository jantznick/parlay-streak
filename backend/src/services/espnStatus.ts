/**
 * Turn an ESPN status into our game status.
 *
 * ESPN reports state "post" for postponed and canceled games too (with a 0-0
 * score), so the state alone must never be read as "the game was played".
 */
export type GameStatus = 'scheduled' | 'in_progress' | 'completed' | 'postponed' | 'canceled';

export interface EspnStatusType {
  name?: string;
  state?: string;
  completed?: boolean;
}

export function mapEspnStatus(type: EspnStatusType | null | undefined): GameStatus {
  const name = (type?.name || '').toUpperCase();
  const state = (type?.state || 'pre').toLowerCase();

  if (name.includes('POSTPONED')) return 'postponed';
  if (name.includes('CANCELED') || name.includes('CANCELLED')) return 'canceled';
  if (state === 'post') {
    // Over but not completed (suspended, for example): it started, and there is no final result.
    return type?.completed === true ? 'completed' : 'in_progress';
  }
  if (state === 'in') return 'in_progress';
  return 'scheduled';
}
