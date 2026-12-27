/**
 * College basketball, checked against the box scores of 672 games. It differs from the NBA in three ways: the plays have other names,
 * ESPN's team rebounds include those no player gets, and the men play two halves instead of four quarters.
 */
import type { TimePeriod } from '../../types/bets';
import type { SportConfig } from '../../types/sports';
import { makeBoxReader, readNumber, type BoxRules, type MetricSource } from './boxScore';
import { BASKETBALL_CONFIG, BOX_RULES, METRIC_SOURCES, participationWith } from './basketball';

const isRebound = (play: any) => ['586', '587'].includes(String(play.type?.id));

/** A team never had more than 13 rebounds that no player got, in 672 games */
const MOST_TEAM_REBOUNDS = 15;

/**
 * ESPN's number for the team includes rebounds no player gets. So the players' may be a few less, never more, and
 * each player's have to be the sum of the offensive and defensive ones. (The play-by-play is no better test: after
 * the game a rebound is sometimes given to another player, and only the box score is changed.)
 */
const reboundsAddUp: MetricSource['addsUp'] = (gameData, players) =>
  (gameData?.boxscore?.teams || []).every((team: any) => {
    const own = players.filter((p) => p.teamId === String(team.team?.id));
    const total = readNumber(team.statistics?.find((s: any) => s.name === 'totalRebounds')?.displayValue);
    const numbers = own.map(({ stats }) => [stats.rebounds, stats.offensiveRebounds, stats.defensiveRebounds].map((value) => readNumber(value)));
    if (own.length === 0 || total === null || numbers.some((n) => n.includes(null) || n[0] !== n[1]! + n[2]!)) return false;
    const rest = total - numbers.reduce((sum, [all]) => sum + all!, 0);
    return rest >= 0 && rest <= MOST_TEAM_REBOUNDS;
  });

// Assists, steals and blocks are only read for the whole game. Turnovers are left out: they often do not add up.
const wholeGame = ({ playerKey, teamKey }: MetricSource): MetricSource => ({ playerKey, teamKey });
const SOURCES: Record<string, MetricSource> = {
  points: METRIC_SOURCES.points,
  // Null: a team's rebounds are the sum of its players'
  rebounds: { playerKey: 'rebounds', teamKey: null, addsUp: reboundsAddUp, count: (play) => (isRebound(play) ? { participant: 0, amount: 1 } : null) },
  assists: wholeGame(METRIC_SOURCES.assists),
  steals: wholeGame(METRIC_SOURCES.steals),
  blocks: wholeGame(METRIC_SOURCES.blocks),
  field_goals_made: METRIC_SOURCES.field_goals_made,
  field_goals_attempted: METRIC_SOURCES.field_goals_attempted,
  three_pointers_made: METRIC_SOURCES.three_pointers_made,
  free_throws_made: METRIC_SOURCES.free_throws_made,
};

/** In 672 games no team used fewer than 6 */
const FEWEST_PLAYERS = 6;

function makeConfig(sport_key: string, display_name: string, periods: BoxRules['periods'], rest: Partial<SportConfig> = {}): SportConfig {
  const box = makeBoxReader({ ...BOX_RULES, sources: SOURCES, periods, participation: participationWith(FEWEST_PLAYERS) });
  return {
    ...BASKETBALL_CONFIG,
    sport_key,
    display_name,
    box,
    getResolutionUTCTime: box.endOf,
    metrics: BASKETBALL_CONFIG.metrics.filter((m) => m.value in SOURCES).map((m) => ({ ...m, endGameStatFetchKey: box.getStat(m.value) })),
    ...rest,
  };
}

/** Quarters, like the NBA */
export const WOMENS_COLLEGE_CONFIG = makeConfig('womens-college-basketball', "Women's College Basketball", BOX_RULES.periods);

const HALVES: TimePeriod[] = ['FULL_GAME', 'H1', 'H2', 'OT'];

export const MENS_COLLEGE_CONFIG = makeConfig(
  'mens-college-basketball',
  "Men's College Basketball",
  { H1: [1], H2: [2], OT: [3, 4, 5, 6, 7, 8] },
  {
    lastPeriods: { H1: 1 },
    minPeriods: 2,
    periodNames: ['1st Half', '2nd Half'],
    time_periods: BASKETBALL_CONFIG.time_periods
      .filter(({ value }) => HALVES.includes(value))
      .map((period) => (period.value === 'H1' ? { ...period, betEndPointKey: { playByPlayCheck: { eventTypeId: BASKETBALL_CONFIG.endPeriodPlay, periodNumber: 1 } } } : period)),
  }
);
