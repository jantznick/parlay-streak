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

type Metric = 'points' | 'rebounds' | 'assists' | 'three_pointers_made' | 'steals' | 'blocks' | 'turnovers' | 'free_throws_made';
type PlayerMetric = Exclude<Metric, 'turnovers'>;

interface PlayerSide { who: 'player'; metric: PlayerMetric }
interface TeamSide { who: 'team'; metric: Metric; period: TimePeriod }

interface Kind {
  key: string;
  first: PlayerSide | TeamSide;
  /** Always the other team's, or one of its players */
  second: PlayerSide | TeamSide;
  /** `a` and `b` are a player's name or "the Suns" */
  ask: (a: string, b: string) => string;
}

const player = (metric: PlayerMetric): PlayerSide => ({ who: 'player', metric });
const team = (metric: Metric, period: TimePeriod = 'FULL_GAME'): TeamSide => ({ who: 'team', metric, period });
const QUARTERS = { Q1: '1st', Q2: '2nd', Q3: '3rd', Q4: '4th' } as const;

const KINDS: Kind[] = [
  { key: 'rebounds-threes', first: player('rebounds'), second: player('three_pointers_made'), ask: (a, b) => `Boards or bombs: more rebounds for ${a}, or more threes for ${b}?` },
  { key: 'assists-rebounds', first: player('assists'), second: player('rebounds'), ask: (a, b) => `Dimes or boards: more assists for ${a}, or more rebounds for ${b}?` },
  { key: 'free-throws-rebounds', first: player('free_throws_made'), second: player('rebounds'), ask: (a, b) => `Free throws or boards: does ${a} make more free throws than ${b} grabs rebounds?` },
  { key: 'free-throws-assists', first: player('free_throws_made'), second: player('assists'), ask: (a, b) => `At the line or on the pass: more free throws for ${a}, or more assists for ${b}?` },
  { key: 'assists-threes', first: player('assists'), second: player('three_pointers_made'), ask: (a, b) => `Pass or shoot: more assists for ${a}, or more threes for ${b}?` },
  { key: 'blocks-threes', first: player('blocks'), second: player('three_pointers_made'), ask: (a, b) => `Swat or splash: more blocks for ${a}, or more threes for ${b}?` },
  { key: 'assists-team-blocks', first: player('assists'), second: team('blocks'), ask: (a, b) => `One passer, a whole team of shot blockers: more assists for ${a}, or more blocks for ${b}?` },
  { key: 'assists-team-steals', first: player('assists'), second: team('steals'), ask: (a, b) => `Sharing or stealing: more assists for ${a}, or more steals for all of ${b}?` },
  { key: 'rebounds-team-threes', first: player('rebounds'), second: team('three_pointers_made'), ask: (a, b) => `One man's boards against a whole team's threes: ${a} or ${b}?` },
  { key: 'rebounds-team-steals', first: player('rebounds'), second: team('steals'), ask: (a, b) => `Grab it or swipe it: more rebounds for ${a}, or more steals for all of ${b}?` },
  { key: 'points-team-assists', first: player('points'), second: team('assists'), ask: (a, b) => `One man against teamwork: more points for ${a}, or more assists for all of ${b}?` },
  { key: 'points-team-turnovers', first: player('points'), second: team('turnovers'), ask: (a, b) => `Buckets or butterfingers: more points for ${a}, or more turnovers for ${b}?` },
  ...(Object.keys(QUARTERS) as Array<keyof typeof QUARTERS>).map((q): Kind => ({
    key: `points-team-${q}`, first: player('points'), second: team('points', q),
    ask: (a, b) => `One man, one quarter: does ${a} score more all game than ${b} do in the ${QUARTERS[q]} quarter?`,
  })),
  { key: 'team-turnovers-threes', first: team('turnovers'), second: team('three_pointers_made'), ask: (a, b) => `Oops or swish: more turnovers for ${a}, or more threes for ${b}?` },
  { key: 'team-half-threes-steals', first: team('three_pointers_made', 'H1'), second: team('steals'), ask: (a, b) => `Quick hands or hot hands: more threes for ${a} by halftime, or more steals for ${b} all game?` },
  { key: 'team-Q1-threes-blocks', first: team('three_pointers_made', 'Q1'), second: team('blocks'), ask: (a, b) => `Hot start or tall wall: more 1st quarter threes for ${a}, or more blocks for ${b} all game?` },
  { key: 'team-Q1-points-assists', first: team('points', 'Q1'), second: team('assists'), ask: (a, b) => `Fast start or good sharing: more 1st quarter points for ${a}, or more assists for ${b} all game?` },
];

const PLAYER_FIELDS = {
  points: 'points', rebounds: 'rebounds', assists: 'assists', three_pointers_made: 'threes',
  steals: 'steals', blocks: 'blocks', free_throws_made: 'freeThrows',
} as const;

/** What a team or player did in a finished game, or null if it is not known */
export function numberIn(game: FinishedGame, participant: Pick<Participant, 'subject_type' | 'subject_id' | 'metric' | 'time_period'>): number | null {
  if (participant.subject_type === 'PLAYER') {
    const found = game.players.find((p) => p.id === participant.subject_id);
    const field = PLAYER_FIELDS[participant.metric as PlayerMetric];
    return participant.time_period === 'FULL_GAME' && found && field ? found[field] ?? null : null;
  }
  const own = [game.home, game.away].find((t) => t.id === participant.subject_id);
  if (!own) return null;
  if (participant.metric !== 'points') return own.counts?.[participant.metric]?.[participant.time_period] ?? null;
  if (participant.time_period === 'FULL_GAME') return own.points;
  if (participant.time_period === 'H1') return own.quarters[0] + own.quarters[1];
  const quarter = ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(participant.time_period);
  return own.quarters[quarter] ?? null;
}

interface Contender {
  participant: Participant;
  /** "Nikola Jokic" or "the Suns" */
  name: string;
  values: number[];
  average: number;
  /** Points a game: the better known, the more fun. Teams count as nobody in particular. */
  fame: number;
  playerId?: string;
}

export interface MatchupInput {
  home: { info: TeamInfo; games: FinishedGame[]; players: PlayerForm[] };
  away: { info: TeamInfo; games: FinishedGame[]; players: PlayerForm[] };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function contenders(side: MatchupInput['home'], wanted: PlayerSide | TeamSide): Contender[] {
  const make = (participant: Participant, games: number[] | Array<number | null>, rest: Pick<Contender, 'name' | 'fame' | 'playerId'>): Contender[] => {
    const values = games.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (values.length < 5 || mean(values) < MIN_AVERAGE) return [];
    return [{ participant, values, average: mean(values), ...rest }];
  };
  if (wanted.who === 'team') {
    const participant: Participant = {
      subject_type: 'TEAM', subject_id: side.info.id, subject_name: side.info.name, metric: wanted.metric, time_period: wanted.period,
    };
    return make(participant, side.games.map((g) => numberIn(g, participant)), { name: `the ${side.info.short}`, fame: 0 });
  }
  return side.players.flatMap((form) =>
    make(
      { subject_type: 'PLAYER', subject_id: form.id, subject_name: form.name, metric: wanted.metric, time_period: 'FULL_GAME' },
      form.games.map((g) => g[PLAYER_FIELDS[wanted.metric]]),
      { name: form.name, fame: mean(form.games.map((g) => g.points)), playerId: form.id }
    )
  );
}

/** How often the first number beats the second plus `line`, over every combination of recent games */
function chanceAbove(first: number[], second: number[], line: number): number {
  let wins = 0;
  for (const a of first) for (const b of second) if (a - b > line) wins++;
  // Recent games look more certain than they are
  const pairs = first.length * second.length;
  return (wins + 0.05 * pairs) / (1.1 * pairs);
}

const maxHeadStart = (average: number) => (average < 5 ? 1 : average < 15 ? 2 : 4);

interface Matchup { kind: Kind; first: Contender; second: Contender; line: number; chance: number; headStart: number }

/** The smallest head start that makes it a coin flip. `line` is what the first side has to win by. */
function balance(kind: Kind, first: Contender, second: Contender): Matchup | null {
  const most = maxHeadStart(Math.min(first.average, second.average));
  let best: Matchup | null = null;
  for (let line = -most - 0.5; line <= most + 0.5; line++) {
    const chance = chanceAbove(first.values, second.values, line);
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
  const plural = helped.participant.subject_type === 'TEAM';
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

const isTeamOnly = (kind: Kind) => kind.first.who === 'team';
/** "points-team-Q1" and "points-team-Q3" are too much alike for one game */
const familyOf = (kind: Kind) => kind.key.replace(/-Q\d$/, '');

/** Up to `count` different matchups for a game. A player is in one at most, and at most one is between teams only. */
export function makeMatchups(input: MatchupInput, seed: number, count: number, used: Set<string>): BetDraft[] {
  const chosen: BetDraft[] = [];
  const taken = new Set(used);
  const families = new Set<string>();
  let teamsOnly = 0;
  for (const kind of shuffled(KINDS, seed)) {
    if (chosen.length === count) break;
    if (families.has(familyOf(kind)) || (isTeamOnly(kind) && teamsOnly > 0)) continue;
    const options = [[input.home, input.away], [input.away, input.home]]
      .flatMap(([a, b]) => contenders(a, kind.first).flatMap((first) => contenders(b, kind.second).map((second) => balance(kind, first, second))))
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
