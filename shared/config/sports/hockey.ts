/**
 * Hockey. Checked against 212 NHL games of December 2026. Giveaways, penalties and penalty minutes are left out:
 * the players' numbers often do not add up to the team's. Goals and assists of a player are left out too: too small.
 */
import type { TimePeriod } from '../../types/bets';
import type { SportConfig } from '../../types/sports';
import { makeBoxReader, type MetricSource } from './boxScore';

const PERIOD_END = '519';
/** Every team dresses 18 skaters. With this many listed, a player who is not listed did not play. */
const FULL_LINEUP = 16;

const by = (typeIds: string[], role: string) => (play: any) => {
  // Attempts in a shootout are no shots
  if (!typeIds.includes(String(play.type?.id)) || play.period?.displayValue === 'SO') return null;
  const participant = (play.participants || []).findIndex((p: any) => p.type === role || (role === 'shooter' && p.type === 'scorer'));
  return participant < 0 ? null : { participant, amount: 1 };
};
const skater = (key: string, count?: MetricSource['count']): MetricSource => ({ playerKey: key, teamKey: key, count });

const HOCKEY_SOURCES: Record<string, MetricSource> = {
  shots: skater('shotsTotal', by(['505', '506'], 'shooter')),
  hits: skater('hits', by(['503'], 'hit-credited')),
  // Not per period: the plays often credit someone else than the box score
  blocked_shots: skater('blockedShots'),
  takeaways: skater('takeaways', by(['1401'], 'taker')),
  faceoffs_won: skater('faceoffsWon', by(['502'], 'face-off-winner')),
  saves: {
    playerKey: 'saves',
    teamKey: null,
    addsUp: (_, players) => {
      const goalies = players.filter((p) => 'shotsAgainst' in p.stats);
      return new Set(goalies.map((p) => p.teamId)).size === 2 &&
        goalies.every((p) => Number(p.stats.saves) + Number(p.stats.goalsAgainst) === Number(p.stats.shotsAgainst));
    },
  },
};

export const HOCKEY_BOX = makeBoxReader({
  sources: HOCKEY_SOURCES,
  // The scoreboard's: whoever wins a shootout gets one goal for it, as in the league's own results
  scoreMetric: 'goals',
  periods: { P1: [1], P2: [2], P3: [3] },
  endPeriodPlay: PERIOD_END,
  minutes: (stats) => {
    const [, minutes, seconds] = /^(\d+):(\d\d)$/.exec(stats.timeOnIce ?? '') ?? [];
    return minutes === undefined ? null : Number(minutes) + Number(seconds) / 60;
  },
  participation: (player, all) => {
    if (player) return player.minutes !== null && player.minutes > 0 ? 'played' : 'unclear';
    const teams = [...new Set(all.map((p) => p.teamId))];
    const complete = teams.length === 2 && teams.every((id) => all.filter((p) => p.teamId === id && 'hits' in p.stats && p.minutes).length >= FULL_LINEUP);
    return complete ? 'out' : 'unlisted';
  },
});

const afterGame = {
  path: 'status.type.completed',
  expectedValue: true,
  filter: { arrayPath: 'header.competitions', filterKey: 'id', filterValuePath: 'header.id' },
};
const period = (value: TimePeriod, label: string, number: number) => ({
  value, label, api_key: `period_${number}`, betEndPointKey: { playByPlayCheck: { eventTypeId: PERIOD_END, periodNumber: number } },
});
const metric = (value: string, label: string, player = true) => ({
  value, label, team: true, player, resolvable: true, endGameStatFetchKey: HOCKEY_BOX.getStat(value),
});

export const HOCKEY_CONFIG: SportConfig = {
  sport_key: 'hockey',
  display_name: 'Hockey',
  box: HOCKEY_BOX,
  scoreMetric: 'goals',
  endPeriodPlay: PERIOD_END,
  lastPeriods: { P1: 1, P2: 2, P3: 3 },
  minPeriods: 3,
  canEndWithoutScore: true,
  getResolutionUTCTime: HOCKEY_BOX.endOf,
  time_periods: [
    { value: 'FULL_GAME', label: 'Full Game', api_key: 'game', betEndPointKey: afterGame },
    period('P1', '1st Period', 1),
    period('P2', '2nd Period', 2),
    period('P3', '3rd Period', 3),
  ],
  metrics: [
    metric('goals', 'Goals', false),
    metric('shots', 'Shots'),
    metric('hits', 'Hits'),
    metric('blocked_shots', 'Blocked Shots'),
    metric('takeaways', 'Takeaways'),
    metric('faceoffs_won', 'Faceoffs Won'),
    metric('saves', 'Saves', false),
  ],
};
