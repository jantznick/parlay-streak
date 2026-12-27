/**
 * Rules for settling bets without a person: which bets qualify, and whether a
 * game's result is certain enough to use. Pure functions, no database or network.
 *
 * Covers NBA, NHL, NFL and college basketball games and every comparison and over/under bet the admin page can make: teams and
 * players, with or without a spread, for the full game, a quarter, a half or overtime.
 * Event bets and other leagues stay with the admin.
 */
import type { Participant } from '@shared/types/bets';
import type { SportConfig } from '@shared/types/sports';
import { withKicker } from '@shared/config/sports/football';
import type { BetConfig } from '../interfaces';
import { configKey, getSportConfig } from './betResolution.service';
import { mapEspnStatus, type GameStatus } from './espnStatus';

/** The leagues whose games are settled automatically */
export const AUTO_SETTLE_LEAGUES = [
  { sport: 'BASKETBALL', league: 'nba' },
  { sport: 'HOCKEY', league: 'nhl' },
  { sport: 'FOOTBALL', league: 'nfl' },
  { sport: 'BASKETBALL', league: 'mens-college-basketball' },
  { sport: 'BASKETBALL', league: 'womens-college-basketball' },
];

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

/** Which of these leagues a saved game belongs to, or null */
export function leagueOf(game: Pick<SettleGame, 'sport' | 'metadata'>) {
  const saved = game.metadata?.league;
  const names = [saved?.id, saved?.slug, saved?.abbreviation].map((value) => String(value ?? '').toLowerCase());
  return AUTO_SETTLE_LEAGUES.find(({ sport, league }) => game.sport?.toUpperCase() === sport && names.includes(league)) ?? null;
}

/** Which sport's rules a game is read by */
export const rulesOf = (game: Pick<SettleGame, 'sport' | 'metadata'>): string => configKey(game.sport, leagueOf(game)?.league);

export const isAutoSettleGame = (game: Pick<SettleGame, 'sport' | 'metadata'>): boolean => leagueOf(game) !== null;

/** The kinds of bets that are settled automatically. Whether this one can be is up to checkBet. */
export function isAutoSettleBet(config: BetConfig | null | undefined): boolean {
  return config?.type === 'COMPARISON' || config?.type === 'THRESHOLD';
}

function participantsOf(config: BetConfig): Participant[] {
  return config.type === 'COMPARISON' ? [config.participant_1, config.participant_2] : [config.participant];
}

/** Adds to a football game's box score what it leaves out about the players in these bets */
export function completeBoxScore(gameData: any, configs: Array<BetConfig | null | undefined>, sport: string): any {
  if (sport.toUpperCase() !== 'FOOTBALL') return gameData;
  return configs
    .filter((config): config is BetConfig => isAutoSettleBet(config))
    .flatMap(participantsOf)
    .filter((p) => p?.subject_type === 'PLAYER' && p.metric === 'kicking_points')
    .reduce((data, p) => withKicker(data, { id: String(p.subject_id), name: p.subject_name }), gameData);
}

/** A team's score comes from the scoreboard, everything else from the box score and the play-by-play. */
export function needsBoxScore(config: BetConfig, sport = 'BASKETBALL'): boolean {
  const { scoreMetric } = getSportConfig(sport);
  return participantsOf(config).some((p) => p?.subject_type !== 'TEAM' || p?.metric !== scoreMetric);
}

export type BetCheck = { kind: 'ok' } | { kind: 'void'; reason: string } | { kind: 'problem'; reason: string };

const problem = (reason: string): BetCheck => ({ kind: 'problem', reason });

/** Whether a bet can be settled from a finished game: yes, no with the reason, or it has to be voided. */
export function checkBet(config: BetConfig, gameData: any, sport = 'BASKETBALL'): BetCheck {
  if (config.type === 'COMPARISON') {
    const { participant_1: first, participant_2: second, spread, operator } = config;
    if (operator !== 'GREATER_THAN') return problem('This kind of comparison is not settled automatically.');
    if (spread && (!['+', '-'].includes(spread.direction) || !Number.isFinite(spread.value) || spread.value < 0)) {
      return problem('The head start is not a number with + or -.');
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

  const checks = participantsOf(config).map((participant) => checkParticipant(participant, gameData, getSportConfig(sport)));
  return checks.find((c) => c.kind === 'problem') ?? checks.find((c) => c.kind === 'void') ?? { kind: 'ok' };
}

function checkParticipant(participant: Participant, gameData: any, { box, scoreMetric }: SportConfig): BetCheck {
  const competitors = findCompetition(gameData)?.competitors || [];
  const id = String(participant?.subject_id);
  const name = participant?.subject_name || 'The player';

  if (participant?.subject_type === 'TEAM') {
    if (!competitors.some((c: any) => String(c.team?.id) === id)) return problem("The pick's team is not in this game.");
  } else if (participant?.subject_type !== 'PLAYER') {
    return problem('The pick is not about a team or a player.');
  }

  const isScore = participant.subject_type === 'TEAM' && participant.metric === scoreMetric;
  if (!isScore && !box.addsUp(gameData, participant.metric)) {
    return problem("The box score is missing, or the players' numbers do not add up to the team's.");
  }

  if (participant.subject_type === 'PLAYER') {
    switch (box.participation(gameData, id)) {
      case 'unlisted': return problem(`${name} is not listed in this game.`);
      case 'out': return { kind: 'void', reason: `${name} did not play.` };
      case 'unclear': return problem(`It is not clear whether ${name} played.`);
    }
  }

  if (participant.time_period === 'OT' && !competitors.some((c: any) => c.linescores?.length > 4)) {
    return { kind: 'void', reason: 'There was no overtime.' };
  }
  return { kind: 'ok' };
}

/** The last period a bet needs, or null when it needs the whole game. */
function lastPeriodOf(config: BetConfig, { lastPeriods }: SportConfig): number | null {
  const periods = participantsOf(config).map((p) => lastPeriods[p?.time_period] ?? 0);
  return periods.every(Boolean) ? Math.max(...periods) : null;
}

/**
 * Whether a bet on a quarter or half can be settled while the game goes on: its period is over and its numbers
 * are certain. When in doubt the answer is no, and the bet is settled after the game like any other.
 */
export function canSettleDuringGame(config: BetConfig, gameData: any, game: SettleGame, now: Date): boolean {
  const sport = getSportConfig(rulesOf(game));
  const period = lastPeriodOf(config, sport);
  const competition = findCompetition(gameData);
  const plays = gameData?.plays;
  if (!period || !competition || !Array.isArray(plays)) return false;
  if (participantsOf(config).some((p) => sport.judgedMetrics?.includes(p.metric))) return false;
  if (String(gameData.header.id) !== String(game.externalId) || !hasSavedTeams(competition, game)) return false;
  if (competition.status?.type?.state !== 'in') return false; // Being played: not suspended

  const end = plays.find((play: any) => String(play.type?.id) === sport.endPeriodPlay && play.period?.number === period);
  const endedAt = parseDate(end?.wallclock);
  if (!endedAt) return false;
  // Until the next period starts a review can still change this one
  const nextStarted = plays.some((play: any) => play.period?.number > period);
  if (!nextStarted && now.getTime() - endedAt.getTime() < SETTLE_DELAY_MS) return false;

  // The scoreboard and the play-by-play have to agree on the score at that moment
  for (const [side, score] of [['home', end.homeScore], ['away', end.awayScore]] as const) {
    const lines = findSide(competition, side).linescores?.slice(0, period).map((line: any) => parseScore(line.displayValue)) ?? [];
    if (lines.length < period || lines.reduce((sum: number, points: number | null) => sum + (points ?? NaN), 0) !== Number(score)) return false;
  }

  // Someone who has not been on the court yet may still not play at all, and then the bet is void
  const onCourt = sport.box.players(gameData).filter((p) => (p.minutes ?? 0) > 0).map((p) => p.id);
  if (participantsOf(config).some((p) => p.subject_type === 'PLAYER' && !onCourt.includes(String(p.subject_id)))) return false;
  return checkBet(config, gameData, rulesOf(game)).kind === 'ok';
}

const findSide = (competition: any, side: 'home' | 'away') =>
  competition.competitors?.find((c: any) => c.homeAway === side);

function hasSavedTeams(competition: any, game: SettleGame): boolean {
  const saved = game.metadata?.apiData?.teams;
  return (['home', 'away'] as const).every(
    (side) => saved?.[side]?.id && String(saved[side].id) === String(findSide(competition, side)?.team?.id)
  );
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
  const home = findSide(competition, 'home');
  const away = findSide(competition, 'away');
  if (competitors.length !== 2 || !home || !away) {
    return { kind: 'uncertain', reason: 'The result does not list one home and one away team.' };
  }

  if (!hasSavedTeams(competition, game)) {
    return { kind: 'uncertain', reason: "The result's teams do not match the saved game." };
  }

  const homeScore = parseScore(home.score);
  const awayScore = parseScore(away.score);
  const { canEndWithoutScore, canTie, minPeriods } = getSportConfig(rulesOf(game));
  if (homeScore === null || awayScore === null || (!canEndWithoutScore && (homeScore === 0 || awayScore === 0))) {
    return { kind: 'uncertain', reason: 'The final score is missing.' };
  }
  if (homeScore === awayScore && !canTie) {
    return { kind: 'uncertain', reason: `Final score is a ${homeScore}-${awayScore} tie, which a game in this league cannot end in.` };
  }
  // In a tie neither team is marked as the winner
  if (!!home.winner !== homeScore > awayScore || !!away.winner !== awayScore > homeScore) {
    return { kind: 'uncertain', reason: 'The listed winner does not match the final score.' };
  }
  for (const [team, score] of [[home, homeScore], [away, awayScore]] as const) {
    const periods = (team.linescores || []).map((line: any) => parseScore(line.displayValue));
    const total = periods.reduce((sum: number, points: number | null) => sum + (points ?? NaN), 0);
    if (periods.length < minPeriods || total !== score) {
      return { kind: 'uncertain', reason: 'The period scores do not add up to the final score.' };
    }
  }

  return { kind: 'final', homeScore, awayScore, endTime };
}
