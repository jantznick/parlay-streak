/**
 * Basketball sport configuration
 * Defines available metrics, time periods, and bet templates
 */

import { TimePeriod } from '../../types/bets';
import type { SportMetric, BetEndPointKey, SportConfig } from '../../types/sports';

// Re-export types for backward compatibility
export type { SportMetric, BetEndPointKey, SportConfig } from '../../types/sports';

type SubjectType = 'TEAM' | 'PLAYER';

/** Where a metric is found in ESPN's box score and how it is counted in the play-by-play. */
interface MetricSource {
  playerKey: string;
  teamKey: string;
  /** "made-attempted" values such as "9-22": which half to read */
  part?: 0 | 1;
  /** How much a play adds, and for whom (the index in play.participants). Null if it adds nothing. */
  count: (play: any) => { participant: number; amount: number } | null;
}

const FIELD_GOALS = 'fieldGoalsMade-fieldGoalsAttempted';
const THREE_POINTERS = 'threePointFieldGoalsMade-threePointFieldGoalsAttempted';
const FREE_THROWS = 'freeThrowsMade-freeThrowsAttempted';
const END_PERIOD = '412';

const isFreeThrow = (play: any) => String(play.type?.text).startsWith('Free Throw');
const isBasket = (play: any) => play.scoringPlay === true && !isFreeThrow(play);
const oneFor = (participant: number, applies: boolean) => (applies ? { participant, amount: 1 } : null);

// Checked against the box scores of 240 NBA games. In "Smith steals", "Smith blocks Jones's shot"
// and "(Smith assists)", Smith is the second participant.
export const METRIC_SOURCES: Record<string, MetricSource> = {
  points: {
    playerKey: 'points',
    teamKey: 'points',
    count: (play) => (play.scoringPlay === true ? { participant: 0, amount: play.scoreValue } : null),
  },
  rebounds: {
    playerKey: 'rebounds',
    teamKey: 'totalRebounds',
    count: (play) => oneFor(0, ['155', '156'].includes(String(play.type?.id))),
  },
  assists: {
    playerKey: 'assists',
    teamKey: 'assists',
    count: (play) => oneFor(1, isBasket(play) && /assists\)/.test(play.text)),
  },
  steals: {
    playerKey: 'steals',
    teamKey: 'steals',
    count: (play) => oneFor(1, /steals\)/.test(play.text)),
  },
  blocks: {
    playerKey: 'blocks',
    teamKey: 'blocks',
    count: (play) => oneFor(1, / blocks /.test(play.text)),
  },
  turnovers: {
    playerKey: 'turnovers',
    teamKey: 'turnovers',
    count: (play) => oneFor(0, /turnover|^traveling$/i.test(play.type?.text)),
  },
  field_goals_made: {
    playerKey: FIELD_GOALS,
    teamKey: FIELD_GOALS,
    part: 0,
    count: (play) => oneFor(0, isBasket(play)),
  },
  field_goals_attempted: {
    playerKey: FIELD_GOALS,
    teamKey: FIELD_GOALS,
    part: 1,
    count: (play) => oneFor(0, play.shootingPlay === true && !isFreeThrow(play)),
  },
  three_pointers_made: {
    playerKey: THREE_POINTERS,
    teamKey: THREE_POINTERS,
    part: 0,
    count: (play) => oneFor(0, isBasket(play) && play.scoreValue === 3),
  },
  free_throws_made: {
    playerKey: FREE_THROWS,
    teamKey: FREE_THROWS,
    part: 0,
    count: (play) => oneFor(0, play.scoringPlay === true && isFreeThrow(play)),
  },
};

/** "17" or one half of "9-22". Anything else is null, never 0. */
function readNumber(value: unknown, part?: 0 | 1): number | null {
  const text = part === undefined ? String(value ?? '') : String(value ?? '').split('-')[part] ?? '';
  return /^\d+$/.test(text) ? Number(text) : null;
}

/** One line per listed player: the team, the player's id and the box score values by key. */
export function getBoxScorePlayers(gameData: any) {
  return (gameData?.boxscore?.players || []).flatMap((group: any) => {
    const table = group.statistics?.[0];
    return (table?.athletes || []).map((line: any) => ({
      id: String(line.athlete?.id),
      teamId: String(group.team?.id),
      didNotPlay: line.didNotPlay === true,
      stats: Object.fromEntries((line.stats || []).map((value: any, i: number) => [table.keys?.[i], value])),
    }));
  }) as Array<{ id: string; teamId: string; didNotPlay: boolean; stats: Record<string, string> }>;
}

function getCompetitor(gameData: any, teamId: string): any {
  const gameId = gameData?.header?.id;
  const competition = gameData?.header?.competitions?.find((c: any) => gameId && String(c.id) === String(gameId));
  return competition?.competitors?.find((c: any) => String(c.team?.id) === String(teamId));
}

function getFullGameStat(gameData: any, subjectId: string, subjectType: SubjectType, metric: string): number | null {
  const source = METRIC_SOURCES[metric];
  if (subjectType === 'PLAYER') {
    const player = getBoxScorePlayers(gameData).find((p) => p.id === String(subjectId));
    return readNumber(player?.stats[source.playerKey], source.part);
  }
  if (metric === 'points') return readNumber(getCompetitor(gameData, subjectId)?.score);
  const team = gameData?.boxscore?.teams?.find((t: any) => String(t.team?.id) === String(subjectId));
  const stat = team?.statistics?.find((s: any) => s.name === source.teamKey);
  return readNumber(stat?.displayValue, source.part);
}

/** Whether a period number belongs to a quarter, half or overtime. The 2nd half is Q3 and Q4, without overtime. */
function isInPeriod(periodNumber: number, period: TimePeriod): boolean {
  switch (period) {
    case 'Q1': return periodNumber === 1;
    case 'Q2': return periodNumber === 2;
    case 'Q3': return periodNumber === 3;
    case 'Q4': return periodNumber === 4;
    case 'H1': return periodNumber === 1 || periodNumber === 2;
    case 'H2': return periodNumber === 3 || periodNumber === 4;
    case 'OT': return periodNumber >= 5;
    default: return false;
  }
}

function getTeamPointsInPeriod(gameData: any, teamId: string, period: TimePeriod): number | null {
  const scores: any[] = getCompetitor(gameData, teamId)?.linescores || [];
  const wanted = scores.filter((_, i) => isInPeriod(i + 1, period)).map((s) => readNumber(s.displayValue));
  const expected = period === 'H1' || period === 'H2' ? 2 : 1;
  if (wanted.length < expected || wanted.includes(null)) return null;
  return (wanted as number[]).reduce((sum, points) => sum + points, 0);
}

/**
 * ESPN's box score has no numbers per quarter, so they are counted from the play-by-play.
 * Null unless the same count over the whole game gives exactly the box score's number.
 */
function getStatFromPlays(
  gameData: any,
  subjectId: string,
  subjectType: SubjectType,
  metric: string,
  period: TimePeriod
): number | null {
  const plays = gameData?.plays;
  if (!Array.isArray(plays)) return null;

  const counted = new Set(
    getBoxScorePlayers(gameData)
      .filter((p) => (subjectType === 'PLAYER' ? p.id : p.teamId) === String(subjectId))
      .map((p) => p.id)
  );
  let inPeriod = 0;
  let inGame = 0;
  for (const play of plays) {
    const found = METRIC_SOURCES[metric].count(play);
    if (!found || !counted.has(String(play.participants?.[found.participant]?.athlete?.id))) continue;
    inGame += found.amount;
    if (isInPeriod(play.period?.number, period)) inPeriod += found.amount;
  }
  return inGame === getFullGameStat(gameData, subjectId, subjectType, metric) ? inPeriod : null;
}

function getStat(metric: string) {
  return (gameData: any, subjectId: string, subjectType: SubjectType, period: TimePeriod = 'FULL_GAME'): number | null => {
    if (period === 'FULL_GAME') return getFullGameStat(gameData, subjectId, subjectType, metric);
    if (subjectType === 'TEAM' && metric === 'points') return getTeamPointsInPeriod(gameData, subjectId, period);
    return getStatFromPlays(gameData, subjectId, subjectType, metric, period);
  };
}

/**
 * Whether each team's box score number is the sum of its players' numbers. When it is not,
 * the box score is still being changed.
 */
export function boxScoreAddsUp(gameData: any, metric: string): boolean {
  const source = METRIC_SOURCES[metric];
  const teams = gameData?.boxscore?.teams || [];
  if (!source || teams.length !== 2) return false;
  const players = getBoxScorePlayers(gameData).filter((p) => Object.keys(p.stats).length > 0);
  return teams.every((team: any) => {
    const teamId = String(team.team?.id);
    const own = players.filter((p) => p.teamId === teamId).map((p) => readNumber(p.stats[source.playerKey], source.part));
    const total = own.reduce((sum: number, value) => sum + (value ?? NaN), 0);
    return own.length > 0 && total === getFullGameStat(gameData, teamId, 'TEAM', metric);
  });
}

/** When a period ended: its "End Period" play, or the last play for the full game and overtime. */
function getBasketballResolutionUTCTime(gameData: any, timePeriod: TimePeriod): Date | undefined {
  const lastPeriod = ({ Q1: 1, Q2: 2, Q3: 3, Q4: 4, H1: 2, H2: 4 } as Partial<Record<TimePeriod, number>>)[timePeriod];
  const end = lastPeriod && Array.isArray(gameData?.plays)
    ? gameData.plays.find((p: any) => String(p.type?.id) === END_PERIOD && p.period?.number === lastPeriod)
    : undefined;
  const time = end?.wallclock || gameData?.meta?.lastPlayWallClock;
  return time ? new Date(time) : undefined;
}

export const BASKETBALL_CONFIG: SportConfig = {
  sport_key: 'basketball',
  display_name: 'Basketball',
  getResolutionUTCTime: getBasketballResolutionUTCTime,
  
  time_periods: [
    {
      value: 'FULL_GAME',
      label: 'Full Game',
      api_key: 'game',
      betEndPointKey: {
        path: 'status.type.completed',
        expectedValue: true,
        filter: {
          arrayPath: 'header.competitions', // API structure - checkBetEndPoint will try header.competitions as fallback
          filterKey: 'id',
          filterValuePath: 'header.id' // API structure - checkBetEndPoint will try header.id as fallback
        }
      }
    },
    {
      value: 'Q1',
      label: '1st Quarter',
      api_key: 'quarter_1',
      betEndPointKey: {
        playByPlayCheck: {
          eventTypeId: '412', // "End Period" event type
          periodNumber: 1 // 1st Quarter
        }
      }
    },
    {
      value: 'Q2',
      label: '2nd Quarter',
      api_key: 'quarter_2',
      betEndPointKey: {
        playByPlayCheck: {
          eventTypeId: '412', // "End Period" event type
          periodNumber: 2 // 2nd Quarter
        }
      }
    },
    {
      value: 'Q3',
      label: '3rd Quarter',
      api_key: 'quarter_3',
      betEndPointKey: {
        playByPlayCheck: {
          eventTypeId: '412', // "End Period" event type
          periodNumber: 3 // 3rd Quarter
        }
      }
    },
    {
      value: 'Q4',
      label: '4th Quarter',
      api_key: 'quarter_4',
      betEndPointKey: {
        playByPlayCheck: {
          eventTypeId: '412', // "End Period" event type
          periodNumber: 4 // 4th Quarter
        }
      }
    },
    {
      value: 'H1',
      label: '1st Half',
      api_key: 'half_1',
      betEndPointKey: {
        playByPlayCheck: {
          eventTypeId: '412', // "End Period" event type
          periodNumber: 2 // H1 is complete when Q2 ends
        }
      }
    },
    {
      value: 'H2',
      label: '2nd Half',
      api_key: 'half_2',
      betEndPointKey: {
        path: 'status.type.completed',
        expectedValue: true,
        filter: {
          arrayPath: 'header.competitions', // API structure - checkBetEndPoint will try header.competitions as fallback
          filterKey: 'id',
          filterValuePath: 'header.id' // API structure - checkBetEndPoint will try header.id as fallback
        }
      }
    },
    {
      value: 'OT',
      label: 'Overtime',
      api_key: 'overtime',
      betEndPointKey: {
        path: 'status.type.completed',
        expectedValue: true,
        filter: {
          arrayPath: 'header.competitions',
          filterKey: 'id',
          filterValuePath: 'header.id'
        }
      }
    },
  ],
  
  metrics: [
    { value: 'points', label: 'Points', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('points') },
    { value: 'rebounds', label: 'Rebounds', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('rebounds') },
    { value: 'assists', label: 'Assists', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('assists') },
    { value: 'steals', label: 'Steals', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('steals') },
    { value: 'blocks', label: 'Blocks', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('blocks') },
    { value: 'turnovers', label: 'Turnovers', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('turnovers') },
    { value: 'field_goals_made', label: 'Field Goals Made', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('field_goals_made') },
    { value: 'field_goals_attempted', label: 'Field Goals Attempted', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('field_goals_attempted') },
    { value: 'three_pointers_made', label: '3-Pointers Made', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('three_pointers_made') },
    { value: 'free_throws_made', label: 'Free Throws Made', team: true, player: true, resolvable: true, endGameStatFetchKey: getStat('free_throws_made') },
  ]
};

// Export registry for all sports
export const SPORT_CONFIGS: Record<string, SportConfig> = {
  basketball: BASKETBALL_CONFIG,
  // Add more sports here as they're implemented
};

