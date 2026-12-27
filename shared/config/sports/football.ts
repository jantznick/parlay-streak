/**
 * Football. Checked against 230 NFL games of the 2026 season. Sacks are left out: the defense's do not always match.
 * There are no player numbers per quarter, so only a team's points can be asked about for a quarter or half.
 */
import type { TimePeriod } from '../../types/bets';
import type { SportConfig } from '../../types/sports';
import { makeBoxReader, readNumber, type MetricSource } from './boxScore';

const PERIOD_END = '412';
const MAIN_TABLES = ['passing', 'rushing', 'receiving', 'defensive'];

const teamStat = (team: any, name: string) => team?.statistics?.find((s: any) => s.name === name)?.displayValue;
const sum = (values: unknown[]) => values.reduce((total: number, value) => total + (readNumber(value) ?? NaN), 0);

/** One table of a team: its players' numbers have to add up to its own total */
function tableAddsUp(gameData: any, table: string, key: string, half?: 0 | 1): boolean {
  const groups = gameData?.boxscore?.players || [];
  return groups.length === 2 && groups.every((group: any) => {
    const found = group.statistics?.find((t: any) => t.name === table);
    // Nobody punted: there is a table without players
    if (!found?.athletes?.length) return !MAIN_TABLES.includes(table) && !!found;
    const at = found.keys.indexOf(key);
    const own = sumOf(found.athletes.map((line: any) => line.stats[at]), half);
    return own !== null && own === readNumber(found.totals?.[at], half);
  });
}
function sumOf(values: unknown[], half?: 0 | 1): number | null {
  const numbers = values.map((value) => readNumber(value, half));
  return numbers.includes(null) ? null : (numbers as number[]).reduce((total, n) => total + n, 0);
}
const inTable = (table: string, key: string, part?: 0 | 1): MetricSource => ({
  playerKey: `${table}.${key}`, teamKey: null, part, addsUp: (gameData) => tableAddsUp(gameData, table, key, part),
});

const FOOTBALL_SOURCES: Record<string, MetricSource> = {
  passing_yards: {
    playerKey: 'passing.passingYards',
    teamKey: null,
    // The table's own total takes off the yards lost in sacks. Every yard thrown is a yard caught.
    addsUp: (gameData) =>
      tableAddsUp(gameData, 'receiving', 'receivingYards') &&
      gameData.boxscore.players.every((group: any) => {
        const total = (table: string, key: string) => {
          const found = group.statistics.find((t: any) => t.name === table);
          return sumOf(found.athletes.map((line: any) => line.stats[found.keys.indexOf(key)]));
        };
        return total('passing', 'passingYards') === total('receiving', 'receivingYards');
      }),
  },
  completions: inTable('passing', 'completions/passingAttempts', 0),
  rushing_yards: inTable('rushing', 'rushingYards'),
  carries: inTable('rushing', 'rushingAttempts'),
  receptions: inTable('receiving', 'receptions'),
  receiving_yards: inTable('receiving', 'receivingYards'),
  tackles: inTable('defensive', 'totalTackles'),
  kicking_points: inTable('kicking', 'totalKickingPoints'),
  punts: inTable('punting', 'punts'),
  first_downs: {
    playerKey: '',
    teamKey: 'firstDowns',
    addsUp: (gameData) => gameData.boxscore.teams.every((team: any) =>
      readNumber(teamStat(team, 'firstDowns')) === sum(['firstDownsPassing', 'firstDownsRushing', 'firstDownsPenalty'].map((name) => teamStat(team, name)))),
  },
};

export const FOOTBALL_BOX = makeBoxReader({
  sources: FOOTBALL_SOURCES,
  scoreMetric: 'points',
  periods: { Q1: [1], Q2: [2], Q3: [3], Q4: [4], H1: [1, 2] },
  endPeriodPlay: PERIOD_END,
  prefixTables: true,
  // On the list, but not in this table: he did none of it
  missingIsZero: true,
  // There are no minutes. Being on the list means he played.
  minutes: () => 1,
  participation: (player, all) => {
    if (player) return 'played';
    const teams = [...new Set(all.map((p) => p.teamId))];
    const complete = teams.length === 2 && teams.every((id) =>
      MAIN_TABLES.every((table) => all.some((p) => p.teamId === id && Object.keys(p.stats).some((key) => key.startsWith(`${table}.`)))));
    return complete ? 'out' : 'unlisted';
  },
});

/**
 * ESPN lists football plays per drive and names the end of a period in four ways. This puts them in one list,
 * as in the other sports.
 */
export function flattenDrives(gameData: any): any {
  if (!gameData?.drives || Array.isArray(gameData.plays)) return gameData;
  const { previous = [], current } = gameData.drives;
  const seen = new Set<string>();
  const plays = [...previous, ...(current ? [current] : [])]
    .flatMap((drive: any) => drive.plays || [])
    .filter((play: any) => !seen.has(String(play.id)) && seen.add(String(play.id)))
    .map((play: any) => (/^End (Period|of Half|of Game|of Regulation)$/i.test(play.type?.text ?? '') ? { ...play, type: { ...play.type, id: PERIOD_END } } : play));
  return { ...gameData, plays };
}

/**
 * When a team never kicks for points, its kicker is not in the box score, which looks as if he did not play. The
 * play-by-play tells whether he kicked off ("A.Borregales kicks 51 yards"), and then he has 0 points.
 */
export function withKicker(gameData: any, player: { id: string; name: string }): any {
  const groups: any[] = gameData?.boxscore?.players || [];
  const kicking = (group: any) => group.statistics?.find((t: any) => t.name === 'kicking');
  const without = groups.filter((group) => kicking(group) && !kicking(group).athletes?.length);
  const listed = groups.some((group) => group.statistics?.some((t: any) => t.athletes?.some((line: any) => String(line.athlete?.id) === player.id)));
  const [first, ...last] = player.name.split(' ');
  const start = `${first[0]}.${last.join(' ')} kicks `;
  if (without.length === 0 || listed || last.length === 0 || !gameData.plays?.some((play: any) => play.text?.includes(start))) return gameData;
  const line = { athlete: { id: player.id, displayName: player.name }, stats: ['0'] };
  const table = { name: 'kicking', keys: ['totalKickingPoints'], totals: ['0'], athletes: [line] };
  const replaced = { ...without[0], statistics: without[0].statistics.map((t: any) => (t.name === 'kicking' ? table : t)) };
  return { ...gameData, boxscore: { ...gameData.boxscore, players: groups.map((group) => (group === without[0] ? replaced : group)) } };
}

const afterGame = {
  path: 'status.type.completed',
  expectedValue: true,
  filter: { arrayPath: 'header.competitions', filterKey: 'id', filterValuePath: 'header.id' },
};
const period = (value: TimePeriod, label: string, last: number) => ({
  value, label, api_key: value.toLowerCase(), betEndPointKey: { playByPlayCheck: { eventTypeId: PERIOD_END, periodNumber: last } },
});
const metric = (value: string, label: string, player = true) => ({
  value, label, team: true, player, resolvable: true, endGameStatFetchKey: FOOTBALL_BOX.getStat(value),
});

export const FOOTBALL_CONFIG: SportConfig = {
  sport_key: 'football',
  display_name: 'Football',
  box: FOOTBALL_BOX,
  scoreMetric: 'points',
  endPeriodPlay: PERIOD_END,
  lastPeriods: { Q1: 1, Q2: 2, H1: 2, Q3: 3, Q4: 4 },
  minPeriods: 4,
  canEndWithoutScore: true,
  canTie: true,
  getResolutionUTCTime: FOOTBALL_BOX.endOf,
  time_periods: [
    { value: 'FULL_GAME', label: 'Full Game', api_key: 'game', betEndPointKey: afterGame },
    period('Q1', '1st Quarter', 1),
    period('Q2', '2nd Quarter', 2),
    period('Q3', '3rd Quarter', 3),
    period('Q4', '4th Quarter', 4),
    period('H1', '1st Half', 2),
  ],
  metrics: [
    metric('points', 'Points', false),
    metric('passing_yards', 'Passing Yards'),
    metric('completions', 'Completions'),
    metric('rushing_yards', 'Rushing Yards'),
    metric('carries', 'Carries'),
    metric('receptions', 'Catches'),
    metric('receiving_yards', 'Receiving Yards'),
    metric('tackles', 'Tackles'),
    metric('kicking_points', 'Kicking Points'),
    metric('punts', 'Punts'),
    metric('first_downs', 'First Downs', false),
  ],
};
