/**
 * Fun matchups: two numbers that normally have nothing to do with each other, such as one player's rebounds
 * against another player's threes. Pure functions: the same input always gives the same matchups.
 *
 * Both numbers have to come out about equal lately. When they nearly do, the smaller one gets a small head
 * start. One side always wins a tie, and the question says which, so a matchup cannot end undecided.
 */
import type { ComparisonConfig, Participant, TimePeriod } from '@shared/types/bets';
import type { FinishedGame } from '../sportsData';
import type { BetDraft, PlayerForm, TeamInfo } from './betRules';

/** A side may look this much better than a coin flip */
const EVEN_MARGIN = 0.08;
/** Numbers smaller than this end in too many ties */
const MIN_AVERAGE = 2;

interface PlayerSide { who: 'player'; metric: string }
interface TeamSide { who: 'team'; metric: string; period: TimePeriod }

export interface MatchupKind {
  key: string;
  first: PlayerSide | TeamSide;
  /** Always the other team's, or one of its players */
  second: PlayerSide | TeamSide;
  /** `a` and `b` are a player's name or "the Suns" */
  ask: (a: string, b: string) => string;
}

export const player = (metric: string): PlayerSide => ({ who: 'player', metric });
export const team = (metric: string, period: TimePeriod = 'FULL_GAME'): TeamSide => ({ who: 'team', metric, period });

/** What a team or player did in a finished game, or null if it is not known */
export function numberIn(game: FinishedGame, participant: Pick<Participant, 'subject_type' | 'subject_id' | 'metric' | 'time_period'>): number | null {
  if (participant.subject_type === 'PLAYER') {
    const found = game.players.find((p) => p.id === participant.subject_id);
    return participant.time_period === 'FULL_GAME' ? found?.numbers[participant.metric] ?? null : null;
  }
  const own = [game.home, game.away].find((t) => t.id === participant.subject_id);
  if (!own) return null;
  const counted = own.counts[participant.metric]?.[participant.time_period];
  // Points and goals are the score, which is usually not among the counts
  if (counted !== undefined || !['points', 'goals'].includes(participant.metric)) return counted ?? null;
  if (participant.time_period === 'FULL_GAME') return own.score;
  if (participant.time_period === 'H1') return own.periods[0] + own.periods[1];
  return own.periods[['1', '2', '3', '4'].indexOf(participant.time_period.slice(1))] ?? null;
}

interface Outcome { value: number; weight: number }

/** Which players' numbers usually come out lower than lately, and by how much: { receptions: 0.13 } */
export type Shortfall = Record<string, number>;

/**
 * A player who stands out lately is often on a good run. 13 percent less than 4 catches is 3 about half of the
 * time and 4 the other half.
 */
function expected(value: number, shortfall: number): Outcome[] {
  const less = value > 0 ? value * shortfall : 0;
  const whole = Math.floor(less);
  const rest = less - whole;
  return [{ value: value - whole, weight: 1 - rest }, { value: value - whole - 1, weight: rest }].filter(({ weight }) => weight > 0);
}

interface Contender {
  participant: Participant;
  /** "Nikola Jokic" or "the Suns" */
  name: string;
  /** What to expect, with how likely each is */
  outcomes: Outcome[];
  average: number;
  /** The better known, the more fun. Teams count as nobody in particular. */
  fame: number;
  playerId?: string;
}

export interface MatchupInput {
  home: { info: TeamInfo; games: FinishedGame[]; players: PlayerForm[] };
  away: { info: TeamInfo; games: FinishedGame[]; players: PlayerForm[] };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function contenders(side: MatchupInput['home'], wanted: PlayerSide | TeamSide, shortfall: Shortfall): Contender[] {
  const make = (participant: Participant, games: number[] | Array<number | null>, rest: Pick<Contender, 'name' | 'fame' | 'playerId'>): Contender[] => {
    const values = games.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (values.length < 5 || mean(values) < MIN_AVERAGE) return [];
    const less = wanted.who === 'player' ? shortfall[wanted.metric] ?? 0 : 0;
    return [{ participant, outcomes: values.flatMap((value) => expected(value, less)), average: mean(values), ...rest }];
  };
  if (wanted.who === 'team') {
    const participant: Participant = {
      subject_type: 'TEAM', subject_id: side.info.id, subject_name: side.info.name, metric: wanted.metric, time_period: wanted.period,
    };
    return make(participant, side.games.map((g) => numberIn(g, participant)), { name: side.info.isPlace ? side.info.short : `the ${side.info.short}`, fame: 0 });
  }
  return side.players.flatMap((form) =>
    make(
      { subject_type: 'PLAYER', subject_id: form.id, subject_name: form.name, metric: wanted.metric, time_period: 'FULL_GAME' },
      form.games.map((g) => g.numbers[wanted.metric]),
      { name: form.name, fame: form.fame, playerId: form.id }
    )
  );
}

/** How often the first number beats the second plus `line`, over every combination of recent games */
function chanceAbove(first: Outcome[], second: Outcome[], line: number): number {
  let wins = 0;
  for (const a of first) for (const b of second) if (a.value - b.value > line) wins += a.weight * b.weight;
  // Recent games look more certain than they are
  const games = (outcomes: Outcome[]) => outcomes.reduce((sum, { weight }) => sum + weight, 0);
  const pairs = games(first) * games(second);
  return (wins + 0.05 * pairs) / (1.1 * pairs);
}

const maxHeadStart = (average: number) => (average < 5 ? 1 : average < 15 ? 2 : average < 40 ? 4 : 10);

interface Matchup { kind: MatchupKind; first: Contender; second: Contender; line: number; chance: number; headStart: number }

/** The smallest head start that makes it a coin flip. `line` is what the first side has to win by. */
function balance(kind: MatchupKind, first: Contender, second: Contender): Matchup | null {
  const most = maxHeadStart(Math.min(first.average, second.average));
  let best: Matchup | null = null;
  for (let line = -most - 0.5; line <= most + 0.5; line++) {
    const chance = chanceAbove(first.outcomes, second.outcomes, line);
    const headStart = Math.abs(line) - 0.5;
    const off = Math.abs(chance - 0.5);
    if (off > EVEN_MARGIN) continue;
    if (!best || headStart < best.headStart || (headStart === best.headStart && off < Math.abs(best.chance - 0.5))) {
      best = { kind, first, second, line, chance, headStart };
    }
  }
  return best;
}

const oneDecimal = (value: number) => value.toFixed(1);

function toDraft({ kind, first, second, line, chance, headStart }: Matchup): BetDraft {
  // Below zero the first side gets the points and the tie, above zero the second
  const helped = line < 0 ? first : second;
  const who = helped.name;
  const plural = who.startsWith('the ');
  const [start, win] = plural ? ['start', 'win'] : ['starts', 'wins'];
  const capital = who[0].toUpperCase() + who.slice(1);
  const rule = headStart > 0 ? `${capital} ${start} ${headStart} up and ${win} a tie.` : `${capital} ${win} a tie.`;
  const config: ComparisonConfig = {
    type: 'COMPARISON', participant_1: first.participant, participant_2: second.participant, operator: 'GREATER_THAN',
    spread: { direction: line < 0 ? '+' : '-', value: Math.abs(line) },
  };
  return {
    autoKey: `matchup:${kind.key}:${first.participant.subject_id}:${second.participant.subject_id}`,
    betType: 'COMPARISON',
    config,
    displayText: `${kind.ask(first.name, second.name)} ${rule}`,
    hint: `Lately ${first.name} averaged ${oneDecimal(first.average)} and ${second.name} ${oneDecimal(second.average)}.`,
    level: 'even',
    chance,
  };
}

/** Puts a list in a fixed order that differs from game to game */
function shuffled<T>(list: T[], seed: number): T[] {
  const result = [...list];
  let state = seed || 1;
  for (let i = result.length - 1; i > 0; i--) {
    state = (Math.imul(state, 48271) ^ (state >>> 15)) >>> 0;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

const isTeamOnly = (kind: MatchupKind) => kind.first.who === 'team' && kind.second.who === 'team';
/** "points-team-Q1" and "points-team-Q3" are too much alike for one game */
const familyOf = (kind: MatchupKind) => kind.key.replace(/-[QP]\d$/, '');

/** Up to `count` different matchups for a game. A player is in one at most, and at most one is between teams only. */
export function makeMatchups(kinds: MatchupKind[], input: MatchupInput, seed: number, count: number, used: Set<string>, shortfall: Shortfall = {}): BetDraft[] {
  const chosen: BetDraft[] = [];
  const taken = new Set(used);
  const families = new Set<string>();
  let teamsOnly = 0;
  for (const kind of shuffled(kinds, seed)) {
    if (chosen.length === count) break;
    if (families.has(familyOf(kind)) || (isTeamOnly(kind) && teamsOnly > 0)) continue;
    const options = [[input.home, input.away], [input.away, input.home]]
      .flatMap(([a, b]) => contenders(a, kind.first, shortfall).flatMap((first) => contenders(b, kind.second, shortfall).map((second) => balance(kind, first, second))))
      .filter((m): m is Matchup => m !== null && ![m.first.playerId, m.second.playerId].some((id) => id && taken.has(id)))
      // The best known players first; a head start costs a little
      .sort((x, y) => y.first.fame + y.second.fame - 2 * y.headStart - (x.first.fame + x.second.fame - 2 * x.headStart) || x.first.participant.subject_id.localeCompare(y.first.participant.subject_id));
    if (options.length === 0) continue;
    const best = options[0];
    chosen.push(toDraft(best));
    families.add(familyOf(kind));
    if (isTeamOnly(kind)) teamsOnly++;
    for (const id of [best.first.playerId, best.second.playerId]) if (id) taken.add(id);
  }
  return chosen;
}
