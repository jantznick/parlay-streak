/**
 * Shared TypeScript types for Parlay Streak
 * These types should match the Prisma schema
 * 
 * Re-export all types from sub-modules for convenience
 */

// Re-export bet configuration types
export * from './bets';

// Re-export bet resolution types
export * from './betResolution';

// Re-export sport configuration types
export * from './sports';

// Domain/Database types
export type GameStatus = 'scheduled' | 'in_progress' | 'completed' | 'postponed' | 'canceled';
export type BetOutcome = 'pending' | 'win' | 'loss' | 'push' | 'void';
export type ParlayStatus = 'building' | 'locked' | 'pending' | 'won' | 'lost' | 'resolution_failed';
export type BetType = 'moneyline' | 'spread' | 'over_under' | 'player_prop' | 'team_prop' | 'game_prop';
export type Sport = 'NBA' | 'NFL' | 'NHL' | 'MLB' | 'EPL' | 'Champions League';

export interface User {
  id: string;
  username: string;
  email: string;
  currentStreak: number;
  longestStreak: number;
  totalPointsEarned: number;
  insuranceLocked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Game {
  id: string;
  externalId?: string;
  sport: Sport;
  homeTeam: string;
  awayTeam: string;
  startTime: Date;
  endTime?: Date;
  status: GameStatus;
  homeScore?: number;
  awayScore?: number;
  metadata?: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface Bet {
  id: string;
  gameId: string;
  betType: BetType;
  description: string;
  betValue: string;
  outcome: BetOutcome;
  priority: number;
  resolvedAt?: Date;
  metadata?: any;
  createdAt: Date;
  updatedAt: Date;
  game?: Game;
}

export interface Parlay {
  id: string;
  userId: string;
  betCount: number;
  parlayValue: number;
  insured: boolean;
  insuranceCost: number;
  status: ParlayStatus;
  lockedAt?: Date;
  resolvedAt?: Date;
  lastGameEndTime?: Date;
  createdAt: Date;
  updatedAt: Date;
  bets?: Bet[];
}

export interface StreakHistory {
  id: string;
  userId: string;
  parlayId?: string;
  oldStreak: number;
  newStreak: number;
  changeAmount: number;
  changeType: 'parlay_win' | 'parlay_loss' | 'insurance_deducted';
  createdAt: Date;
}

// API Response types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: {
    message: string;
    code?: string;
  };
}

// Leaderboard types
export const LEADERBOARDS = ['current-streak', 'longest-streak', 'hot-hand', 'total-points', 'monthly', 'weekly'] as const;
export type LeaderboardName = (typeof LEADERBOARDS)[number];

/** Public, so usernames and streak data only (see the privacy policy): never ids or emails. */
export interface LeaderboardEntry {
  rank: number; // players with the same value share a rank
  username: string;
  value: number; // streak or points; for hot-hand, points per hour
  gained?: number; // hot-hand only: how much the streak grew in the last 24 hours
  isYou: boolean;
  isBot: boolean; // a house player, not a person
}

export interface Leaderboard {
  board: LeaderboardName;
  entries: LeaderboardEntry[];
  you: LeaderboardEntry | null; // the signed-in player's own place, also when it is below the entries shown
  periodStart?: string; // monthly and weekly only
}


// Daily bets
/** A game on the home page with the few bets shown for it */
export interface SampleGame {
  id: string;
  sport: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  status: string;
  metadata: { apiData: { teams: { home: { id: string }; away: { id: string } } } };
  bets: Array<{
    id: string;
    betType: string;
    displayText: string;
    config: any;
    priority: number;
    hint: string | null;
    level: string | null; // 'even' or 'easier'
  }>;
}

export interface DailyBetsRunSummary {
  games: number; // games whose bets were looked at
  made: number;
  replaced: number; // same bet, new line
  kept: number;
  closed: number; // no longer open for new picks
  problems: string[];
  resultsThrough?: string; // the last day whose results are in the averages
}

/** What the admin page shows about the daily bets */
export interface DailyBetsOverview {
  automatic: boolean;
  running: boolean;
  lastRun: { finishedAt: string; ok: boolean; summary: DailyBetsRunSummary } | null;
  days: Array<{ day: string; games: number; bets: number }>;
}
