/** What the daily bets of the NBA are made of */
import type { LeagueRules } from './betRules';
import { player, team, type MatchupKind } from './matchups';

const QUARTERS = { Q1: '1st', Q2: '2nd', Q3: '3rd', Q4: '4th' } as const;

const MATCHUPS: MatchupKind[] = [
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
  ...(Object.keys(QUARTERS) as Array<keyof typeof QUARTERS>).map((q): MatchupKind => ({
    key: `points-team-${q}`, first: player('points'), second: team('points', q),
    ask: (a, b) => `One man, one quarter: does ${a} score more all game than ${b} do in the ${QUARTERS[q]} quarter?`,
  })),
  { key: 'team-turnovers-threes', first: team('turnovers'), second: team('three_pointers_made'), ask: (a, b) => `Oops or swish: more turnovers for ${a}, or more threes for ${b}?` },
  { key: 'team-half-threes-steals', first: team('three_pointers_made', 'H1'), second: team('steals'), ask: (a, b) => `Quick hands or hot hands: more threes for ${a} by halftime, or more steals for ${b} all game?` },
  { key: 'team-Q1-threes-blocks', first: team('three_pointers_made', 'Q1'), second: team('blocks'), ask: (a, b) => `Hot start or tall wall: more 1st quarter threes for ${a}, or more blocks for ${b} all game?` },
  { key: 'team-Q1-points-assists', first: team('points', 'Q1'), second: team('assists'), ask: (a, b) => `Fast start or good sharing: more 1st quarter points for ${a}, or more assists for ${b} all game?` },
];

export const NBA: LeagueRules = {
  sport: 'basketball',
  league: 'nba',
  name: 'NBA',
  scoreMetric: 'points',
  daysBack: 25,
  minMinutes: 22,
  fameMetric: 'points',
  famePerMetric: 1,
  matchups: MATCHUPS,
  // In 387 games of this season these came out lower than the ten games before; rebounds, assists and team numbers did not
  shortfall: { three_pointers_made: 0.12, free_throws_made: 0.08, points: 0.04 },
  simple: {
    points: { minAverage: 12, ask: (who, n, rival) => `Will ${who} score ${n} or more against the ${rival}?` },
    rebounds: { minAverage: 6, ask: (who, n, rival) => `Will ${who} grab ${n} or more rebounds against the ${rival}?` },
    assists: { minAverage: 4.5, ask: (who, n, rival) => `Will ${who} hand out ${n} or more assists against the ${rival}?` },
    three_pointers_made: { minAverage: 1.8, ask: (who, n, rival) => `Will ${who} hit ${n} or more threes against the ${rival}?` },
  },
  easier: ['points'],
  fillers: { duel: { metric: 'points', ask: (a, b) => `Who scores more: ${a} or ${b}?` }, teamPoints: true, players: ['rebounds', 'assists', 'three_pointers_made', 'points'] },
};
