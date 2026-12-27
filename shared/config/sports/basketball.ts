/**
 * Basketball sport configuration
 * Defines available metrics, time periods, and bet templates
 */

import type { SportConfig } from '../../types/sports';
import { makeBoxReader, type BoxRules, type MetricSource } from './boxScore';

// Re-export types for backward compatibility
export type { SportMetric, BetEndPointKey, SportConfig } from '../../types/sports';

const FIELD_GOALS = 'fieldGoalsMade-fieldGoalsAttempted';
const THREE_POINTERS = 'threePointFieldGoalsMade-threePointFieldGoalsAttempted';
const FREE_THROWS = 'freeThrowsMade-freeThrowsAttempted';
const END_PERIOD = '412';

// College games call it "MadeFreeThrow"
const isFreeThrow = (play: any) => /^(Free Throw|MadeFreeThrow)/.test(String(play.type?.text));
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

/** In 155 games no team used fewer than 8 */
const FEWEST_PLAYERS = 8;

/** With everyone who played on the list, someone who is not on it did not play: injured players are often left out. */
export const participationWith = (fewestPlayers: number): BoxRules['participation'] => (player, all) => {
  if (!player) {
    const teams = [...new Set(all.map((p) => p.teamId))];
    const complete = teams.length === 2 && teams.every((id) => all.filter((p) => p.teamId === id && p.minutes).length >= fewestPlayers);
    return complete ? 'out' : 'unlisted';
  }
  if (player.didNotPlay && Object.keys(player.stats).length === 0) return 'out';
  // "--" minutes: ESPN lists the player with zeros and does not say whether he played.
  return player.didNotPlay || player.minutes === null ? 'unclear' : 'played';
};

export const BOX_RULES: BoxRules = {
  sources: METRIC_SOURCES,
  scoreMetric: 'points',
  // The 2nd half is Q3 and Q4, without overtime
  periods: { Q1: [1], Q2: [2], Q3: [3], Q4: [4], H1: [1, 2], H2: [3, 4], OT: [5, 6, 7, 8, 9, 10] },
  endPeriodPlay: END_PERIOD,
  minutes: (stats) => (/^\d+$/.test(stats.minutes ?? '') ? Number(stats.minutes) : null),
  participation: participationWith(FEWEST_PLAYERS),
};
const BOX = makeBoxReader(BOX_RULES);
export const getBoxScorePlayers = BOX.players;
export const boxScoreAddsUp = BOX.addsUp;
const { getStat } = BOX;

export const BASKETBALL_CONFIG: SportConfig = {
  sport_key: 'basketball',
  display_name: 'Basketball',
  box: BOX,
  scoreMetric: 'points',
  endPeriodPlay: END_PERIOD,
  // ESPN counts the 2nd half and overtime with the game
  lastPeriods: { Q1: 1, Q2: 2, H1: 2, Q3: 3, Q4: 4 },
  // Seen live: a block in the 2nd quarter was credited in the 3rd, and one in the 3rd taken back in the 4th
  judgedMetrics: ['rebounds', 'assists', 'steals', 'blocks', 'turnovers'],
  minPeriods: 4,
  canEndWithoutScore: false,
  getResolutionUTCTime: BOX.endOf,
  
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
