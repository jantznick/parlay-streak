/**
 * Reads a team's or player's numbers from ESPN's game summary, the same way for every sport. What differs per sport
 * (which numbers there are, which periods, who counts as having played) is in that sport's own file.
 */
import type { TimePeriod } from '../../types/bets';
import type { BoxPlayer, BoxReader } from '../../types/sports';

type SubjectType = 'TEAM' | 'PLAYER';

/** Where a metric is found in ESPN's box score and how it is counted in the play-by-play. */
export interface MetricSource {
  playerKey: string;
  /** Null: ESPN gives no team number, so it is the sum of the players' */
  teamKey: string | null;
  /** "made-attempted" values such as "9-22": which half to read */
  part?: 0 | 1;
  /** How much a play adds, and for whom (the index in play.participants). Null if it adds nothing. */
  count?: (play: any) => { participant: number; amount: number } | null;
  /** Instead of comparing the players' sum with the team's number */
  addsUp?: (gameData: any, players: BoxPlayer[]) => boolean;
}

export interface BoxRules {
  sources: Record<string, MetricSource>;
  /** The metric of the scoreboard. A team's number comes from there, also per period. */
  scoreMetric: string;
  periods: Partial<Record<TimePeriod, number[]>>;
  /** ESPN's number for the play that ends a period */
  endPeriodPlay: string;
  /** Tables use the same names for different things: a passer's interceptions and a defender's */
  prefixTables?: boolean;
  /** A listed player without a number did none of it, instead of the number being unknown */
  missingIsZero?: boolean;
  minutes: (stats: Record<string, string>) => number | null;
  participation: (player: BoxPlayer | undefined, all: BoxPlayer[]) => ReturnType<BoxReader['participation']>;
}

/** "17", "-3", or one half of "9-22" or "23/37". Anything else is null, never 0. */
export function readNumber(value: unknown, part?: 0 | 1): number | null {
  const text = part === undefined ? String(value ?? '') : String(value ?? '').split(/[-/]/)[part] ?? '';
  return /^-?\d+$/.test(text) ? Number(text) : null;
}

export function getCompetitor(gameData: any, teamId: string): any {
  const gameId = gameData?.header?.id;
  const competition = gameData?.header?.competitions?.find((c: any) => gameId && String(c.id) === String(gameId));
  return competition?.competitors?.find((c: any) => String(c.team?.id) === String(teamId));
}

export function makeBoxReader(rules: BoxRules): BoxReader {
  const { sources, scoreMetric } = rules;
  const isInPeriod = (number: number, period: TimePeriod) => rules.periods[period]?.includes(number) ?? false;

  /** One line per listed player: the team, the player's id and the box score values by key. */
  function players(gameData: any): BoxPlayer[] {
    const lines = (gameData?.boxscore?.players || []).flatMap((group: any) =>
      (group.statistics || []).flatMap((table: any) =>
        (table?.athletes || []).map((line: any) => ({ line, table, teamId: String(group.team?.id) }))
      )
    );
    const byId = new Map<string, BoxPlayer>();
    for (const { line, table, teamId } of lines) {
      const id = String(line.athlete?.id);
      const prefix = rules.prefixTables ? `${table.name}.` : '';
      const stats = Object.fromEntries((line.stats || []).map((value: any, i: number) => [`${prefix}${table.keys?.[i]}`, value]));
      const known = byId.get(`${teamId} ${id}`);
      if (known) {
        Object.assign(known.stats, stats);
        continue;
      }
      byId.set(`${teamId} ${id}`, {
        id, teamId, stats, name: line.athlete?.displayName || '', group: table.name ?? '', didNotPlay: line.didNotPlay === true, minutes: null,
      });
    }
    return [...byId.values()].map((player) => ({ ...player, minutes: rules.minutes(player.stats) }));
  }

  const numberOf = (player: BoxPlayer | undefined, metric: string) =>
    readNumber(player?.stats[sources[metric].playerKey], sources[metric].part);
  /** Lines without this number are of another kind of player: a goalie has no hits */
  const having = (list: BoxPlayer[], metric: string) => list.filter((p) => sources[metric].playerKey in p.stats);
  const total = (list: BoxPlayer[], metric: string) =>
    list.length === 0 ? null : list.reduce((sum, p) => sum + (numberOf(p, metric) ?? NaN), 0);

  function fullGame(gameData: any, id: string, type: SubjectType, metric: string): number | null {
    const source = sources[metric];
    if (type === 'PLAYER') {
      const player = players(gameData).find((p) => p.id === String(id));
      if (!source || !player) return null;
      return rules.missingIsZero && !(source.playerKey in player.stats) ? 0 : numberOf(player, metric);
    }
    if (metric === scoreMetric) return readNumber(getCompetitor(gameData, id)?.score);
    if (!source.teamKey) {
      const own = having(players(gameData), metric).filter((p) => p.teamId === String(id));
      if (own.length === 0 && rules.missingIsZero) return 0;
      const sum = total(own, metric);
      return Number.isFinite(sum) ? sum : null;
    }
    const team = gameData?.boxscore?.teams?.find((t: any) => String(t.team?.id) === String(id));
    return readNumber(team?.statistics?.find((s: any) => s.name === source.teamKey)?.displayValue, source.part);
  }

  function scoreInPeriod(gameData: any, teamId: string, period: TimePeriod): number | null {
    const scores: any[] = getCompetitor(gameData, teamId)?.linescores || [];
    const wanted = scores.filter((_, i) => isInPeriod(i + 1, period)).map((s) => readNumber(s.displayValue));
    const expected = period === 'OT' ? 1 : rules.periods[period]?.length ?? 1;
    if (wanted.length < expected || wanted.includes(null)) return null;
    return (wanted as number[]).reduce((sum, points) => sum + points, 0);
  }

  /**
   * ESPN's box score has no numbers per period, so they are counted from the play-by-play.
   * Null unless the same count over the whole game gives exactly the box score's number.
   */
  function fromPlays(gameData: any, id: string, type: SubjectType, metric: string, period: TimePeriod): number | null {
    const plays = gameData?.plays;
    const count = sources[metric]?.count;
    if (!Array.isArray(plays) || !count) return null;

    const counted = new Set(players(gameData).filter((p) => (type === 'PLAYER' ? p.id : p.teamId) === String(id)).map((p) => p.id));
    let inPeriod = 0;
    let inGame = 0;
    for (const play of plays) {
      const found = count(play);
      if (!found || !counted.has(String(play.participants?.[found.participant]?.athlete?.id))) continue;
      inGame += found.amount;
      if (isInPeriod(play.period?.number, period)) inPeriod += found.amount;
    }
    return inGame === fullGame(gameData, id, type, metric) ? inPeriod : null;
  }

  return {
    players,
    getStat: (metric) => (gameData, id, type, period = 'FULL_GAME') => {
      if (period === 'FULL_GAME') return fullGame(gameData, id, type, metric);
      if (type === 'TEAM' && metric === scoreMetric) return scoreInPeriod(gameData, id, period);
      return fromPlays(gameData, id, type, metric, period);
    },
    addsUp(gameData, metric) {
      const source = sources[metric];
      const teams = gameData?.boxscore?.teams || [];
      if (!source || teams.length !== 2) return false;
      const listed = players(gameData).filter((p) => Object.keys(p.stats).length > 0);
      if (source.addsUp) return source.addsUp(gameData, listed);
      return teams.every((team: any) => {
        const teamId = String(team.team?.id);
        const own = having(listed, metric).filter((p) => p.teamId === teamId);
        const number = readNumber(team.statistics?.find((s: any) => s.name === source.teamKey)?.displayValue, source.part);
        return own.length > 0 && total(own, metric) === (metric === scoreMetric ? fullGame(gameData, teamId, 'TEAM', metric) : number);
      });
    },
    participation(gameData, playerId) {
      const all = players(gameData);
      return rules.participation(all.find((p) => p.id === String(playerId)), all);
    },
    /** When a period ended: its last play, or the last play of all for the full game and overtime. */
    endOf(gameData, period) {
      const last = period === 'OT' ? undefined : rules.periods[period]?.slice(-1)[0];
      const end = last && Array.isArray(gameData?.plays)
        ? gameData.plays.find((p: any) => String(p.type?.id) === rules.endPeriodPlay && p.period?.number === last)
        : undefined;
      const time = end?.wallclock || gameData?.meta?.lastPlayWallClock;
      return time ? new Date(time) : undefined;
    },
  };
}
