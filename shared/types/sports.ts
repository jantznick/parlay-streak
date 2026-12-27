/**
 * Sport configuration types
 */

import { TimePeriod } from './bets';

export interface SportMetric {
  value: string;
  label: string;
  team: boolean;
  player: boolean;
  api_path_team?: string;
  api_path_player?: string;
  resolvable: boolean;
  endGameStatFetchKey?: string | ((gameData: any, subjectId: string, subjectType: 'TEAM' | 'PLAYER', period?: TimePeriod) => number | null);
}

export interface BetEndPointKey {
  path?: string; // JSON path to check, supports filtering with [filter:key=value] syntax
  expectedValue?: any; // Expected value when period is complete (e.g., true, "post")
  filter?: {
    arrayPath: string; // Path to the array to filter (e.g., "header.competitions")
    filterKey: string; // Key to filter by (e.g., "id")
    filterValuePath: string; // Path to get the filter value (e.g., "header.id")
  };
  // For play-by-play based checks (e.g., quarter endings)
  playByPlayCheck?: {
    eventTypeId: string; // e.g., "412" for "End Period"
    periodNumber: number; // e.g., 1 for Q1, 2 for Q2, etc.
  };
}

/** One line of a box score */
export interface BoxPlayer {
  id: string;
  name: string;
  teamId: string;
  /** ESPN's name for the table: "forwards", "goalies" */
  group: string;
  didNotPlay: boolean;
  stats: Record<string, string>;
  minutes: number | null;
}

export type StatReader = (gameData: any, subjectId: string, subjectType: 'TEAM' | 'PLAYER', period?: TimePeriod) => number | null;

/** Reads a sport's numbers from a game summary (shared/config/sports/boxScore.ts) */
export interface BoxReader {
  players: (gameData: any) => BoxPlayer[];
  getStat: (metric: string) => StatReader;
  /** Whether the players' numbers add up to the team's. When not, the box score is still being changed. */
  addsUp: (gameData: any, metric: string) => boolean;
  /** 'out': did not play. 'unlisted': not in this game's list, and it is not known why. */
  participation: (gameData: any, playerId: string) => 'played' | 'out' | 'unclear' | 'unlisted';
  endOf: (gameData: any, period: TimePeriod) => Date | undefined;
}

export interface SportConfig {
  sport_key: string;
  display_name: string;
  time_periods: Array<{
    value: TimePeriod;
    label: string;
    api_key: string;
    betEndPointKey?: BetEndPointKey;
  }>;
  metrics: SportMetric[];
  box: BoxReader;
  /** The metric of the scoreboard: points, or goals */
  scoreMetric: string;
  /** ESPN's number for the play that ends a period */
  endPeriodPlay: string;
  /** Picks on these are settled when that period is over; the others after the game */
  lastPeriods: Partial<Record<TimePeriod, number>>;
  /** Numbers the scorer still changes after the period is over, so picks on them always wait for the end of the game */
  judgedMetrics?: string[];
  /** A finished game has at least this many period scores */
  minPeriods: number;
  /** Whether a team can finish with a score of 0 */
  canEndWithoutScore: boolean;
  /** Whether a game can end in a tie. A pick on the winner is then a push. */
  canTie?: boolean;
  /** What the periods are called while a game is on, when the time periods above do not say it */
  periodNames?: string[];
  /**
   * Get the resolution UTC time for a specific time period
   * This determines when a bet for that period was actually resolved
   * @param gameData The full game data object
   * @param timePeriod The time period to get resolution time for
   * @returns The UTC Date when that period ended, or undefined if not found
   */
  getResolutionUTCTime?: (gameData: any, timePeriod: TimePeriod) => Date | undefined;
}

