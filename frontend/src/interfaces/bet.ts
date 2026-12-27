/**
 * Bet-related interfaces for the frontend
 */

export interface Bet {
  id: string;
  betType: string;
  displayText: string;
  priority: number;
  outcome?: string;
  config?: any;
  displayTextOverride?: string;
  needsAdminResolution?: boolean;
  adminResolutionNotes?: string | null;
  /** The recent numbers behind a daily bet */
  hint?: string | null;
  level?: string | null;
  /** 'auto': made by the daily run and not edited */
  source?: string;
  /** Set when the bet takes no new picks */
  closedReason?: string | null;
  metadata?: {
    /** Only sent to admins */
    settledByHand?: { result: string; reason: string; by: { id: string; username: string }; at: string };
    corrections?: Array<{ from: string; to: string; reason: string; by: { id: string; username: string }; at: string }>;
  } | null;
}

/** A bet a person has to look at */
export interface ReviewBet extends Bet {
  game: {
    homeTeam: string;
    awayTeam: string;
    startTime: string;
    status: string;
    metadata?: any;
  };
}

export interface BetSelection {
  id: string;
  betId: string;
  bet: Bet & {
    game: {
      id: string;
      homeTeam: string;
      awayTeam: string;
      startTime: string;
      status?: string;
      sport?: string;
      homeScore?: number | null;
      awayScore?: number | null;
      metadata?: any;
    };
  };
  selectedSide: string;
  status: string;
  outcome?: string;
  game: {
    id: string;
    homeTeam: string;
    awayTeam: string;
    startTime: string;
    status?: string;
    sport?: string;
    homeScore?: number | null;
    awayScore?: number | null;
    metadata?: any;
  };
}

