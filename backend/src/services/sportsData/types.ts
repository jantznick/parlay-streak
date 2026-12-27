/**
 * What the app needs from a sports data provider. Everything that reads scores, schedules or rosters
 * goes through this, so the provider can be replaced by writing one new class (see README.md, Sports data).
 */
import type { TimePeriod } from '@shared/types/bets';
import type { ApiSportsGame } from '../../interfaces';

export interface RecentTeam {
  id: string;
  /** The final score: points, or goals */
  score: number;
  /** The score per quarter or period, overtime after the last */
  periods: number[];
  /** The team's other numbers, per metric and period. A number that does not add up is left out. */
  counts: Record<string, Partial<Record<TimePeriod, number>>>;
}

export interface RecentPlayer {
  id: string;
  name: string;
  teamId: string;
  minutes: number;
  /** Per metric, named as in shared/config/sports */
  numbers: Record<string, number>;
}

/** A finished game in our own shape. Players who did not play are left out. */
export interface FinishedGame {
  id: string;
  startTime: string;
  home: RecentTeam;
  away: RecentTeam;
  players: RecentPlayer[];
}

export interface RosterPlayer {
  id: string;
  name: string;
  /** On the active roster, with no injury listed (a "day-to-day" player is not available) */
  available: boolean;
}

export interface SportsDataSource {
  /** The games of one US Eastern day (YYYY-MM-DD) */
  getGames(sport: string, league: string, date: string): Promise<ApiSportsGame[]>;
  /** Final numbers of a finished game, or null if they are missing or do not add up */
  getFinishedGame(sport: string, league: string, gameId: string): Promise<FinishedGame | null>;
  /** Who is on a team now, and who can play */
  getRosterPlayers(sport: string, league: string, teamId: string): Promise<RosterPlayer[]>;
  /**
   * The full game summary that settling reads. This is still ESPN's own shape: another provider has to
   * translate its answer into it, or autoSettleRules.ts and shared/config/sports have to change with it.
   */
  getGameData(sport: string, league: string, gameId: string): Promise<any>;
  /** The raw roster the admin page's bet form reads */
  getTeamRoster(sport: string, league: string, teamId: string): Promise<any | null>;
  getSupportedSports(): Array<{ sport: string; leagues: Array<{ id: string; name: string }> }>;
}
