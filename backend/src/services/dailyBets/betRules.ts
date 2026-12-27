/**
 * The rules that make a game's daily bets from recent results. Pure functions: the same input always gives
 * the same bets. Only kinds that autoSettleRules.ts settles without a person are made here.
 *
 * Every line ends in .5, so it cannot end exactly on the line. A line is put where the recent numbers say
 * both sides are about equally likely ("even"); some bets lean one way on purpose ("easier").
 */
import type { ComparisonConfig, Participant, ThresholdConfig, TimePeriod } from '@shared/types/bets';
import type { FinishedGame, RecentPlayer, RosterPlayer } from '../sportsData';
import { makeMatchups, type MatchupKind, type Shortfall } from './matchups';
import { NBA } from './nba';

export const BETS_PER_GAME = 6;
/** Most of a game's bets are odd matchups (matchups.ts); the others are simple ones to start with */
const MATCHUPS = 4;
/** Players and teams are judged by this many of their latest games. */
const FORM_GAMES = 10;
const MIN_GAMES = 5;

/** How far an NBA team's points usually land from what was expected */
const TEAM_POINTS_SPREAD = 12.5;
const PERIOD_SPREAD = { Q1: 6.5, H1: 9.5 } as const;

/**
 * No side of any bet may look better than EASIER.max. A player's "even" line has both sides within 50 +/- 8 percent.
 * Only a line put low on purpose is called "easier": over 251 past games the leaning side of those won 64 percent,
 * while winners and duels that looked just as lopsided came out about even (npm run check-daily-bets).
 */
const EVEN_MARGIN = 0.08;
const EASIER = { min: 0.6, target: 0.65, max: 0.7 };

export type Level = 'even' | 'easier';

export interface BetDraft {
  /** What the bet is about. The line can change from day to day, this does not. */
  autoKey: string;
  betType: 'COMPARISON' | 'THRESHOLD';
  config: ComparisonConfig | ThresholdConfig;
  displayText: string;
  hint: string;
  level: Level;
  /** How likely the first side (or "over") looks, from recent numbers */
  chance: number;
}

export interface TeamInfo {
  id: string;
  name: string;
  /** "Celtics" */
  short: string;
  /** `short` is the school, "Duke": many college teams share a nickname */
  isPlace?: boolean;
}

export interface GameInput {
  externalId: string;
  home: TeamInfo;
  away: TeamInfo;
  rosters: { home: RosterPlayer[]; away: RosterPlayer[] };
}

/** What the bets of one league are made of (nba.ts, nhl.ts) */
export interface LeagueRules {
  sport: string;
  league: string;
  name: string;
  /** The metric of the scoreboard */
  scoreMetric: string;
  homeAdvantage: number;
  /** How far a result usually lands from what was expected */
  marginSpread: number;
  /** Recent results are read this far back: about ten games per team */
  daysBack: number;
  /** A player with fewer minutes a game is no regular */
  minMinutes: number;
  /** The best known players have the most of this */
  fameMetric: string;
  /** Makes it about as large as an NBA player's points */
  famePerMetric: number;
  matchups: MatchupKind[];
  shortfall?: Shortfall;
  /** Simple questions about one player */
  simple: Record<string, { minAverage: number; ask: (who: string, n: number, rival: string) => string }>;
  /** Which of these the easier question is about, best first */
  easier: string[];
  /** For a game with too few good matchups */
  /** Only a player who was in the team's last game: for a league without a list of injuries */
  lastGameOnly?: boolean;
  /** Which games get picks. Without it, all of them. */
  isWanted?: (game: { rankedTeams: number }) => boolean;
  /** Teams are called by their school */
  bySchool?: boolean;
  fillers: { duel?: { metric: string; ask: (a: string, b: string) => string }; teamPoints?: boolean; players: string[] };
}

export interface PlayerForm {
  id: string;
  name: string;
  side: 'home' | 'away';
  fame: number;
  /** Latest first */
  games: RecentPlayer[];
}

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const oneDecimal = (value: number) => value.toFixed(1);

/** The chance that a normally spread number is below z (Abramowitz and Stegun 26.2.17) */
export function normalChance(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

const isClose = (chance: number): boolean => Math.max(chance, 1 - chance) <= EASIER.max;

function levelOf(chance: number): Level | null {
  const favorite = Math.max(chance, 1 - chance);
  if (favorite <= 0.5 + EVEN_MARGIN) return 'even';
  return favorite >= EASIER.min - 0.02 && favorite <= EASIER.max ? 'easier' : null;
}

/** Turns the same games into a different, but fixed, mix for each game. */
function variantOf(externalId: string): number {
  // FNV-1a and a final mix, so that ids in a row (which games of one day have) still differ in every bit
  let hash = 0x811c9dc5;
  for (const char of externalId) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** Everything the rules need from recent games, worked out once for all games. `recent` may be in any order. */
export class RecentForm {
  private readonly games: FinishedGame[];
  private readonly ratings = new Map<string, number>();
  private readonly byTeam = new Map<string, FinishedGame[]>();
  private readonly byPlayer = new Map<string, RecentPlayer[]>();

  constructor(recent: FinishedGame[], readonly rules: LeagueRules = NBA) {
    this.games = [...recent].sort((a, b) => b.startTime.localeCompare(a.startTime));
    const add = <T>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...(map.get(key) || []), value]);
    for (const game of this.games) {
      add(this.byTeam, game.home.id, game);
      add(this.byTeam, game.away.id, game);
      for (const player of game.players) add(this.byPlayer, player.id, player);
    }
    this.rateTeams();
  }

  /** Points better or worse than an average team, corrected for opponents and home games */
  private rateTeams() {
    for (const id of this.byTeam.keys()) this.ratings.set(id, 0);
    for (let round = 0; round < 10; round++) {
      const next = new Map<string, number>();
      for (const [id, games] of this.byTeam) {
        const sum = games.reduce((total, game) => {
          const own = game.home.id === id ? game.home : game.away;
          const rival = game.home.id === id ? game.away : game.home;
          const home = own === game.home ? this.rules.homeAdvantage : -this.rules.homeAdvantage;
          return total + own.score - rival.score - home + this.ratings.get(rival.id)!;
        }, 0);
        // A few games say little, so they are pulled towards average
        next.set(id, sum / (games.length + 5));
      }
      for (const [id, rating] of next) this.ratings.set(id, rating);
    }
  }

  gamesOf(teamId: string): FinishedGame[] {
    return (this.byTeam.get(teamId) || []).slice(0, FORM_GAMES);
  }

  knows(teamId: string): boolean {
    return this.gamesOf(teamId).length >= MIN_GAMES;
  }

  expectedMargin(homeId: string, awayId: string): number {
    return this.ratings.get(homeId)! - this.ratings.get(awayId)! + this.rules.homeAdvantage;
  }

  /** "7-3", or "7-2-1" with a tie */
  record(teamId: string): string {
    const margins = this.gamesOf(teamId).map((g) => (g.home.id === teamId ? 1 : -1) * (g.home.score - g.away.score));
    const [wins, losses, ties] = [margins.filter((m) => m > 0).length, margins.filter((m) => m < 0).length, margins.filter((m) => m === 0).length];
    return `${wins}-${losses}${ties > 0 ? `-${ties}` : ''}`;
  }

  /** What a team scores in a period: its own average, moved by what this opponent usually gives up */
  expectedPoints(teamId: string, rivalId: string, count: (team: { score: number; periods: number[] }) => number) {
    const own = (g: FinishedGame, id: string) => (g.home.id === id ? g.home : g.away);
    const other = (g: FinishedGame, id: string) => (g.home.id === id ? g.away : g.home);
    const scored = average(this.gamesOf(teamId).map((g) => count(own(g, teamId))));
    const allowed = average(this.gamesOf(rivalId).map((g) => count(other(g, rivalId))));
    const usual = average(this.games.flatMap((g) => [count(g.home), count(g.away)]));
    // Ten games overstate how unusual a team is, so only three quarters of the difference counts
    const expected = usual + 0.75 * (scored - usual + (allowed - usual));
    return { expected, average: scored, games: this.gamesOf(teamId).length };
  }

  /**
   * The players a bet can be about: on the team now, no injury listed, a regular part of the team, and
   * seen in one of its last two games (or the very last one, see lastGameOnly). Best known first.
   */
  players(side: 'home' | 'away', teamId: string, roster: RosterPlayer[]): PlayerForm[] {
    const teamGames = this.gamesOf(teamId);
    const latest = teamGames.slice(0, this.rules.lastGameOnly ? 1 : 2);
    return roster
      .filter((player) => player.available)
      .map((player) => {
        const games = (this.byPlayer.get(player.id) || []).slice(0, FORM_GAMES);
        const fame = games.length > 0 ? average(games.map((g) => g.numbers[this.rules.fameMetric])) * this.rules.famePerMetric : 0;
        return { id: player.id, name: player.name, side, games, fame };
      })
      .filter(
        (player) =>
          player.games.length >= MIN_GAMES &&
          average(player.games.map((g) => g.minutes)) >= this.rules.minMinutes &&
          latest.some((game) => game.players.some((p) => p.id === player.id && p.teamId === teamId))
      )
      .sort((a, b) => b.fame - a.fame || a.id.localeCompare(b.id));
  }
}

function spreadOf(values: number[]): number {
  const mean = average(values);
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  // Ten games can look steadier than a player is
  return Math.max(Math.sqrt(variance), Math.sqrt(mean));
}

/** The chance of going over a line: half from how often it happened, half from the average and the usual spread */
export function chanceOver(values: number[], line: number): number {
  const happened = (values.filter((value) => value > line).length + 1) / (values.length + 2);
  const expected = 1 - normalChance((line - average(values)) / spreadOf(values));
  return (happened + expected) / 2;
}

/** The .5 line whose chance of "over" is closest to the target, or null if none is close enough */
function findLine(values: number[], level: Level): { line: number; chance: number } | null {
  const target = level === 'even' ? 0.5 : EASIER.target;
  let best: { line: number; chance: number } | null = null;
  for (let line = 0.5; line <= Math.max(...values); line++) {
    const chance = chanceOver(values, line);
    if (!best || Math.abs(chance - target) < Math.abs(best.chance - target)) best = { line, chance };
  }
  return best && levelOf(best.chance) === level && (level === 'even' || best.chance > 0.5) ? best : null;
}

const team = (info: TeamInfo, metric: string, period: TimePeriod = 'FULL_GAME'): Participant => ({
  subject_type: 'TEAM', subject_id: info.id, subject_name: info.name, metric, time_period: period,
});
const player = (form: PlayerForm, metric: string): Participant => ({
  subject_type: 'PLAYER', subject_id: form.id, subject_name: form.name, metric, time_period: 'FULL_GAME',
});
const versus = (first: Participant, second: Participant, spread?: ComparisonConfig['spread']): ComparisonConfig => ({
  type: 'COMPARISON', participant_1: first, participant_2: second, operator: 'GREATER_THAN', ...(spread ? { spread } : {}),
});
const over = (participant: Participant, threshold: number): ThresholdConfig => ({
  type: 'THRESHOLD', participant, operator: 'OVER', threshold,
});

function draft(
  autoKey: string, config: BetDraft['config'], chance: number, displayText: string, hint: string, level: Level = 'even'
): BetDraft | null {
  return isClose(chance) ? { autoKey, betType: config.type, config, displayText, hint, level, chance } : null;
}

/** Who wins, or by how much when one team looks clearly better. The first side is the better team. */
function winnerBet(game: GameInput, form: RecentForm): BetDraft | null {
  const { scoreMetric, marginSpread } = form.rules;
  const margin = form.expectedMargin(game.home.id, game.away.id);
  const [better, other] = margin >= 0 ? [game.home, game.away] : [game.away, game.home];
  const lead = Math.abs(margin);
  const hint = `Wins and losses lately: ${better.short} ${form.record(better.id)}, ${other.short} ${form.record(other.id)}.`;

  const winChance = normalChance(lead / marginSpread);
  if (isClose(winChance)) {
    return draft('winner', versus(team(better, scoreMetric), team(other, scoreMetric)), winChance, `Who wins: ${better.short} or ${other.short}?`, hint);
  }
  const line = Math.floor(lead) + 0.5;
  return draft(
    'winner',
    versus(team(better, scoreMetric), team(other, scoreMetric), { direction: '-', value: line }),
    normalChance((lead - line) / marginSpread),
    `Will the ${better.short} beat the ${other.short} by ${line + 0.5} or more?`,
    hint
  );
}

/** One team's points: the whole game, the 1st quarter or the 1st half */
function teamBet(game: GameInput, form: RecentForm, variant: number): BetDraft | null {
  const [own, rival] = variant % 2 ? [game.home, game.away] : [game.away, game.home];
  const period = (['FULL_GAME', 'Q1', 'H1'] as const)[(variant >>> 1) % 3];
  const count = (t: { score: number; periods: number[] }) =>
    period === 'FULL_GAME' ? t.score : period === 'Q1' ? t.periods[0] : t.periods[0] + t.periods[1];
  const { expected, average: usual, games } = form.expectedPoints(own.id, rival.id, count);
  const line = Math.floor(expected) + 0.5;
  const spread = period === 'FULL_GAME' ? TEAM_POINTS_SPREAD : PERIOD_SPREAD[period];
  const when = { FULL_GAME: '', Q1: ' in the 1st quarter', H1: ' in the 1st half' }[period];
  return draft(
    `team-points:${own.id}:${period}`,
    over(team(own, 'points', period), line),
    normalChance((expected - line) / spread),
    `Will the ${own.short} score ${line + 0.5} or more${when} against the ${rival.short}?`,
    `The ${own.short} average ${oneDecimal(usual)}${when} over their last ${games} games.`
  );
}

function playerBet(game: GameInput, { simple }: LeagueRules, form: PlayerForm, stat: string, level: Level): BetDraft | null {
  const values = form.games.map((g) => g.numbers[stat]);
  if (average(values) < simple[stat].minAverage) return null;
  const found = findLine(values, level);
  if (!found) return null;
  const goal = found.line + 0.5;
  const rival = form.side === 'home' ? game.away : game.home;
  const times = values.filter((value) => value >= goal).length;
  return draft(
    `player:${form.id}:${stat}`,
    over(player(form, stat), found.line),
    found.chance,
    simple[stat].ask(form.name, goal, rival.short),
    `Averages ${oneDecimal(average(values))} over the last ${values.length} games, with ${goal} or more in ${times} of them.`,
    level
  );
}

/** Which of two opposing players has more of something. Closest averages first. */
function duelBet({ simple, fillers: { duel } }: LeagueRules, players: PlayerForm[]): BetDraft | null {
  if (!duel) return null;
  const { metric } = duel;
  const values = (p: PlayerForm) => p.games.map((g) => g.numbers[metric]);
  const pairs = players
    .filter((p) => p.side === 'home')
    .flatMap((home) => players.filter((p) => p.side === 'away').map((away) => ({ home, away })))
    .filter(({ home, away }) => Math.min(average(values(home)), average(values(away))) >= simple[metric].minAverage)
    .map((pair) => ({ ...pair, gap: average(values(pair.home)) - average(values(pair.away)) }))
    .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap));
  if (pairs.length === 0) return null;
  const { home, away, gap } = pairs[0];
  return draft(
    `duel:${home.id}:${away.id}`,
    versus(player(home, metric), player(away, metric)),
    normalChance(gap / Math.hypot(spreadOf(values(home)), spreadOf(values(away)))),
    duel.ask(home.name, away.name),
    `Lately ${home.name} averaged ${oneDecimal(average(values(home)))} and ${away.name} ${oneDecimal(average(values(away)))}.`
  );
}

/** The player ids a bet is about */
export function playersIn(config: any): string[] {
  return [config?.participant, config?.participant_1, config?.participant_2]
    .filter((p) => p?.subject_type === 'PLAYER')
    .map((p) => String(p.subject_id));
}

/** The best bets for one game, the main one first. Each player is in one bet at most. */
export function makeBets(game: GameInput, form: RecentForm): BetDraft[] {
  if (!form.knows(game.home.id) || !form.knows(game.away.id)) return [];
  const { rules } = form;
  const variant = variantOf(game.externalId);
  const bets: BetDraft[] = [];
  const used = new Set<string>();
  const add = (bet: BetDraft | null | undefined): boolean => {
    if (!bet) return false;
    bets.push(bet);
    playersIn(bet.config).forEach((id) => used.add(id));
    return true;
  };

  const all = [
    ...form.players('home', game.home.id, game.rosters.home),
    ...form.players('away', game.away.id, game.rosters.away),
  ];
  const free = () => all.filter((p) => !used.has(p.id));
  /** The first of these players the rules can make a bet about */
  const addFirst = (players: PlayerForm[], stat: string, level: Level) =>
    players.some((p) => add(playerBet(game, rules, p, stat, level)));
  const by = (stat: string) => free().sort((a, b) => average(b.games.map((g) => g.numbers[stat])) - average(a.games.map((g) => g.numbers[stat])));

  if (!rules.bySchool) add(winnerBet(game, form));
  const side = (key: 'home' | 'away') => ({ info: game[key], games: form.gamesOf(game[key].id), players: all.filter((p) => p.side === key) });
  makeMatchups(rules.matchups, { home: side('home'), away: side('away') }, variant, MATCHUPS, used, rules.shortfall).forEach(add);
  // An easier one for whoever is new here
  const from = (list: string[], turn: number) => [...list.slice(turn % list.length), ...list.slice(0, turn % list.length)];
  from(rules.easier, variant >>> 4).some((stat) => addFirst(by(stat), stat, 'easier'));
  // Simple ones fill the gaps when there were not enough good matchups
  if (bets.length < BETS_PER_GAME) add(duelBet(rules, free()));
  if (bets.length < BETS_PER_GAME && rules.fillers.teamPoints) add(teamBet(game, form, variant));
  for (const stat of from(rules.fillers.players, variant >>> 4)) {
    if (bets.length < BETS_PER_GAME) addFirst(by(stat), stat, 'even');
  }
  return bets.slice(0, BETS_PER_GAME);
}
