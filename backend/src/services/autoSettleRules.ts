/**
 * Rules for settling bets without a person: which bets qualify, and whether a
 * game's result is certain enough to use. Pure functions, no database or network.
 *
 * Covers NBA games and every comparison and over/under bet the admin page can make: teams and
 * players, with or without a spread, for the full game, a quarter, a half or overtime.
 * Event bets and other leagues stay with the admin.
 */
import { boxScoreAddsUp, getBoxScorePlayers } from '@shared/config/sports/basketball';
import type { Participant } from '@shared/types/bets';
import type { BetConfig } from '../interfaces';
import { mapEspnStatus, type GameStatus } from './espnStatus';

export const AUTO_SETTLE_SPORT = 'BASKETBALL';
export const AUTO_SETTLE_LEAGUE = 'nba';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Wait this long after the last play, so a last-second review can still change the score. */
export const SETTLE_DELAY_MS = 10 * MINUTE;
/** Player and other box score numbers are still corrected after the game, so they wait longer. */
export const BOX_SCORE_DELAY_MS = 30 * MINUTE;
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

/** The kinds of bets that are settled automatically. Whether this one can be is up to checkBet. */
export function isAutoSettleBet(config: BetConfig | null | undefined): boolean {
  return config?.type === 'COMPARISON' || config?.type === 'THRESHOLD';
}

function participantsOf(config: BetConfig): Participant[] {
  return config.type === 'COMPARISON' ? [config.participant_1, config.participant_2] : [config.participant];
}

/** Team points come from the scoreboard, everything else from the box score and the play-by-play. */
export function needsBoxScore(config: BetConfig): boolean {
  return participantsOf(config).some((p) => p?.subject_type !== 'TEAM' || p?.metric !== 'points');
}

export type BetCheck = { kind: 'ok' } | { kind: 'void'; reason: string } | { kind: 'problem'; reason: string };

const problem = (reason: string): BetCheck => ({ kind: 'problem', reason });

/** Whether a bet can be settled from a finished game: yes, no with the reason, or it has to be voided. */
export function checkBet(config: BetConfig, gameData: any): BetCheck {
  if (config.type === 'COMPARISON') {
    const { participant_1: first, participant_2: second, spread, operator } = config;
    if (operator !== 'GREATER_THAN') return problem('This kind of comparison is not settled automatically.');
    if (spread && (!['+', '-'].includes(spread.direction) || !Number.isFinite(spread.value) || spread.value < 0)) {
      return problem('The spread is not a number with + or -.');
    }
    const key = (p: Participant) => [p?.subject_type, p?.subject_id, p?.metric, p?.time_period].join('|');
    if (key(first) === key(second)) return problem('Both sides of the pick are the same.');
  } else if (config.type === 'THRESHOLD') {
    if (!['OVER', 'UNDER'].includes(config.operator) || !Number.isFinite(config.threshold)) {
      return problem('The over/under line is not a number.');
    }
  } else {
    return problem('This kind of pick is not settled automatically.');
  }

  const checks = participantsOf(config).map((participant) => checkParticipant(participant, gameData));
  return checks.find((c) => c.kind === 'problem') ?? checks.find((c) => c.kind === 'void') ?? { kind: 'ok' };
}

function checkParticipant(participant: Participant, gameData: any): BetCheck {
  const competitors = findCompetition(gameData)?.competitors || [];
  const id = String(participant?.subject_id);
  const name = participant?.subject_name || 'The player';

  if (participant?.subject_type === 'TEAM') {
    if (!competitors.some((c: any) => String(c.team?.id) === id)) return problem("The pick's team is not in this game.");
  } else if (participant?.subject_type !== 'PLAYER') {
    return problem('The pick is not about a team or a player.');
  }

  const isScore = participant.subject_type === 'TEAM' && participant.metric === 'points';
  if (!isScore && !boxScoreAddsUp(gameData, participant.metric)) {
    return problem("The box score is missing, or the players' numbers do not add up to the team's.");
  }

  if (participant.subject_type === 'PLAYER') {
    const player = getBoxScorePlayers(gameData).find((p) => p.id === id);
    if (!player) return problem(`${name} is not listed in this game.`);
    const hasStats = Object.keys(player.stats).length > 0;
    if (player.didNotPlay && !hasStats) return { kind: 'void', reason: `${name} did not play.` };
    // "--" minutes: ESPN lists the player with zeros and does not say whether he played.
    if (player.didNotPlay || !/^\d+$/.test(player.stats.minutes ?? '')) {
      return problem(`It is not clear whether ${name} played.`);
    }
  }

  if (participant.time_period === 'OT' && !competitors.some((c: any) => c.linescores?.length > 4)) {
    return { kind: 'void', reason: 'There was no overtime.' };
  }
  return { kind: 'ok' };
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
