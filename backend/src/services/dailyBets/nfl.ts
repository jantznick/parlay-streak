/** What the daily bets of the NFL are made of. The numbers come from 230 games of the 2026 season. */
import type { LeagueRules } from './betRules';
import { player, team, type MatchupKind } from './matchups';

const QUARTERS = { Q1: '1st', Q2: '2nd', Q3: '3rd', Q4: '4th' } as const;

const MATCHUPS: MatchupKind[] = [
  { key: 'rushing-receiving', first: player('rushing_yards'), second: player('receiving_yards'), ask: (a, b) => `Legs or hands: more rushing yards for ${a}, or more receiving yards for ${b}?` },
  { key: 'catches-tackles', first: player('receptions'), second: player('tackles'), ask: (a, b) => `Catch or crush: more catches for ${a}, or more tackles for ${b}?` },
  { key: 'catches-kicks', first: player('receptions'), second: player('kicking_points'), ask: (a, b) => `Gloves or boots: more catches for ${a}, or more points kicked by ${b}?` },
  { key: 'catches-punts', first: player('receptions'), second: team('punts'), ask: (a, b) => `Hold on or boot it away: more catches for ${a}, or more punts for ${b}?` },
  { key: 'tackles-kicks', first: player('tackles'), second: player('kicking_points'), ask: (a, b) => `Thump or thwack: more tackles for ${a}, or more points kicked by ${b}?` },
  { key: 'carries-first-downs', first: player('carries'), second: team('first_downs'), ask: (a, b) => `One pair of legs, a whole offense: more carries for ${a}, or more first downs for ${b}?` },
  { key: 'carries-half-points', first: player('carries'), second: team('points', 'H1'), ask: (a, b) => `Handoffs or scoreboard: more carries for ${a} all game, or more points for ${b} by halftime?` },
  { key: 'completions-points', first: player('completions'), second: team('points'), ask: (a, b) => `Spirals or scoreboard: more completions for ${a}, or more points for ${b}?` },
  { key: 'completions-first-downs', first: player('completions'), second: team('first_downs'), ask: (a, b) => `Throw it or move it: more completions for ${a}, or more first downs for ${b}?` },
  { key: 'completions-team-carries', first: player('completions'), second: team('carries'), ask: (a, b) => `Air or ground: more completions for ${a}, or more running plays for ${b}?` },
  ...(Object.keys(QUARTERS) as Array<keyof typeof QUARTERS>).map((q): MatchupKind => ({
    key: `kicks-team-${q}`, first: player('kicking_points'), second: team('points', q),
    ask: (a, b) => `One kicker, one quarter: does ${a} kick more points all game than ${b} score in the ${QUARTERS[q]} quarter?`,
  })),
  { key: 'team-first-downs-points', first: team('first_downs'), second: team('points'), ask: (a, b) => `Chains or scoreboard: more first downs for ${a}, or more points for ${b}?` },
  { key: 'team-punts-first-quarter', first: team('punts'), second: team('points', 'Q1'), ask: (a, b) => `Slow day or fast start: more punts for ${a} all game, or more points for ${b} in the 1st quarter?` },
];

export const NFL: LeagueRules = {
  sport: 'football',
  league: 'nfl',
  name: 'NFL',
  scoreMetric: 'points',
  homeAdvantage: 1.8,
  marginSpread: 12.5,
  daysBack: 80,
  // ESPN gives no minutes; what a player usually does decides who is asked about
  minMinutes: 0,
  fameMetric: 'fame',
  famePerMetric: 1,
  matchups: MATCHUPS,
  // In 321 games of two seasons these came out lower than the ten games before; carries, kicks and team numbers did not
  shortfall: { receptions: 0.13, receiving_yards: 0.08, completions: 0.06, tackles: 0.06 },
  simple: {
    receptions: { minAverage: 3.5, ask: (who, n, rival) => `Will ${who} make ${n} or more catches against the ${rival}?` },
    rushing_yards: { minAverage: 40, ask: (who, n, rival) => `Will ${who} run for ${n} or more yards against the ${rival}?` },
    passing_yards: { minAverage: 160, ask: (who, n, rival) => `Will ${who} throw for ${n} or more yards against the ${rival}?` },
    tackles: { minAverage: 5, ask: (who, n, rival) => `Will ${who} make ${n} or more tackles against the ${rival}?` },
  },
  easier: ['passing_yards', 'receptions', 'rushing_yards'],
  fillers: { players: ['receptions', 'tackles', 'rushing_yards'] },
};
