/**
 * Rules for settling bets without a person: which bets qualify, and whether a
 * game's result is certain enough to use. Pure functions, no database or network.
 *
 * Covers NBA games and two bets: which team wins, and one team's points over/under,
 * both for the full game. Everything else stays with the admin.
 */
import type { BetConfig } from '../interfaces';
import { mapEspnStatus, type GameStatus } from './espnStatus';

export const AUTO_SETTLE_SPORT = 'BASKETBALL';
export const AUTO_SETTLE_LEAGUE = 'nba';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Wait this long after the last play, so a last-second review can still change the score. */
export const SETTLE_DELAY_MS = 10 * MINUTE;
/** Used instead when ESPN does not say when the last play was. */
export const SETTLE_DELAY_FROM_START_MS = 4 * HOUR;
/** A game with no final result this long after its start needs a person to look. */
export const OVERDUE_MS = 12 * HOUR;
/** Still postponed or canceled this long after the planned start: void, as the game rules say. */
export const VOID_AFTER_MS = 24 * HOUR;

export interface SettleGame {
  externalId: string | null;
  sport: string;
  startTime: Date;
  metadata: any;
}

export type GameAssessment =
  | { kind: 'final'; homeScore: number; awayScore: number; endTime: Date | null }
  | { kind: 'waiting'; status: GameStatus; startTime: Date }
  | { kind: 'called_off'; status: 'postponed' | 'canceled'; reason: string }
  | { kind: 'void'; status: 'postponed' | 'canceled'; reason: string }
  | { kind: 'uncertain'; reason: string };

export function isAutoSettleGame(game: Pick<SettleGame, 'sport' | 'metadata'>): boolean {
  const league = game.metadata?.league;
  return (
    game.sport?.toUpperCase() === AUTO_SETTLE_SPORT &&
    [league?.id, league?.slug, league?.abbreviation].some(
      (value) => String(value ?? '').toLowerCase() === AUTO_SETTLE_LEAGUE
    )
  );
}

function isTeamFullGamePoints(participant: any): boolean {
  return (
    participant?.subject_type === 'TEAM' &&
    participant?.metric === 'points' &&
    participant?.time_period === 'FULL_GAME'
  );
}

/** A plain winner bet (no spread) or one team's points over/under. */
export function isSimpleBet(config: BetConfig | null | undefined): boolean {
  if (config?.type === 'COMPARISON') {
    return (
      !config.spread &&
      isTeamFullGamePoints(config.participant_1) &&
      isTeamFullGamePoints(config.participant_2)
    );
  }
  if (config?.type === 'THRESHOLD') {
    return isTeamFullGamePoints(config.participant);
  }
  return false;
}

/** Returns what is wrong with a simple bet, or null if it can be settled from this game. */
export function findBetProblem(config: BetConfig, gameData: any): string | null {
  const competitors = findCompetition(gameData)?.competitors || [];
  const teamIds = competitors.map((c: any) => String(c.team?.id));

  if (config.type === 'COMPARISON') {
    const first = String(config.participant_1.subject_id);
    const second = String(config.participant_2.subject_id);
    if (first === second || !teamIds.includes(first) || !teamIds.includes(second)) {
      return "The bet's teams do not match the teams in this game.";
    }
    return null;
  }
  if (config.type === 'THRESHOLD') {
    if (!teamIds.includes(String(config.participant.subject_id))) {
      return "The bet's team is not in this game.";
    }
    if (typeof config.threshold !== 'number' || !Number.isFinite(config.threshold)) {
      return 'The over/under line is not a number.';
    }
    return null;
  }
  return 'This kind of bet is not settled automatically.';
}

function findCompetition(gameData: any): any {
  const id = gameData?.header?.id;
  if (!id) return undefined;
  return gameData.header.competitions?.find((c: any) => String(c.id) === String(id));
}

function parseScore(value: unknown): number | null {
  return /^\d+$/.test(String(value ?? '')) ? Number(value) : null;
}

function parseDate(value: unknown): Date | null {
  const date = value ? new Date(String(value)) : null;
  return date && !isNaN(date.getTime()) ? date : null;
}

/** Decide what a fresh ESPN game summary lets us do with the bets on that game. */
export function assessGame(gameData: any, game: SettleGame, now: Date): GameAssessment {
  const competition = findCompetition(gameData);
  if (!competition || String(gameData.header.id) !== String(game.externalId)) {
    return { kind: 'uncertain', reason: 'The results source returned no data, or a different game.' };
  }

  const type = competition.status?.type;
  const status = mapEspnStatus(type);
  // ESPN may move a game to a new time and keep its id.
  const startTime = parseDate(competition.date) ?? game.startTime;
  const age = now.getTime() - startTime.getTime();

  if (status === 'postponed' || status === 'canceled') {
    if (age >= VOID_AFTER_MS) {
      return { kind: 'void', status, reason: `Game ${status}.` };
    }
    return {
      kind: 'called_off',
      status,
      reason: `Game ${status}. Picks are voided if this has not changed 24 hours after the planned start.`,
    };
  }

  if (status !== 'completed') {
    if (age >= OVERDUE_MS) {
      return { kind: 'uncertain', reason: `No final result 12 hours after the start (${type?.description || 'unknown status'}).` };
    }
    return { kind: 'waiting', status, startTime };
  }

  if (type?.name !== 'STATUS_FINAL') {
    return { kind: 'uncertain', reason: `Unusual final status: ${type?.description || type?.name || 'unknown'}.` };
  }

  const endTime = parseDate(gameData.meta?.lastPlayWallClock);
  const settled = endTime
    ? now.getTime() - endTime.getTime() >= SETTLE_DELAY_MS
    : age >= SETTLE_DELAY_FROM_START_MS;
  if (!settled) {
    return { kind: 'waiting', status: 'in_progress', startTime };
  }

  const competitors = competition.competitors || [];
  const home = competitors.find((c: any) => c.homeAway === 'home');
  const away = competitors.find((c: any) => c.homeAway === 'away');
  if (competitors.length !== 2 || !home || !away) {
    return { kind: 'uncertain', reason: 'The result does not list one home and one away team.' };
  }

  const savedTeams = game.metadata?.apiData?.teams;
  if (
    String(savedTeams?.home?.id) !== String(home.team?.id) ||
    String(savedTeams?.away?.id) !== String(away.team?.id)
  ) {
    return { kind: 'uncertain', reason: "The result's teams do not match the saved game." };
  }

  const homeScore = parseScore(home.score);
  const awayScore = parseScore(away.score);
  if (!homeScore || !awayScore) {
    return { kind: 'uncertain', reason: 'The final score is missing.' };
  }
  if (homeScore === awayScore) {
    return { kind: 'uncertain', reason: `Final score is a ${homeScore}-${awayScore} tie, which an NBA game cannot end in.` };
  }
  if (home.winner !== homeScore > awayScore || away.winner !== awayScore > homeScore) {
    return { kind: 'uncertain', reason: 'The listed winner does not match the final score.' };
  }
  for (const [team, score] of [[home, homeScore], [away, awayScore]] as const) {
    const periods = (team.linescores || []).map((line: any) => parseScore(line.displayValue));
    const total = periods.reduce((sum: number, points: number | null) => sum + (points ?? NaN), 0);
    if (periods.length < 4 || total !== score) {
      return { kind: 'uncertain', reason: 'The quarter scores do not add up to the final score.' };
    }
  }

  return { kind: 'final', homeScore, awayScore, endTime };
}
