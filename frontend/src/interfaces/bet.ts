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
}

/** An unsettled bet a person has to look at */
export interface ReviewBet extends Bet {
  game: {
    homeTeam: string;
    awayTeam: string;
    startTime: string;
    status: string;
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

