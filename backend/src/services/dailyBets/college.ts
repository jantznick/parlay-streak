/**
 * What the daily bets of college basketball are made of, men and women. There are up to 150 games a day, so only
 * the biggest get picks. ESPN lists no injuries here, so a player has to have been in the team's last game.
 */
import type { LeagueRules } from './betRules';
import { player, team, type MatchupKind } from './matchups';

/**
 * COLLEGE_GAMES in the settings: "both-ranked" (the default) is games where both teams are in the top 25,
 * "one-ranked" every game with a top 25 team, "off" none. Games that already have picks keep them.
 */
export function wantedGames(setting: string | undefined): NonNullable<LeagueRules['isWanted']> {
  const least = { 'one-ranked': 1, off: Infinity }[setting?.trim().toLowerCase() ?? ''] ?? 2;
  return ({ rankedTeams }) => rankedTeams >= least;
}

const MATCHUPS: MatchupKind[] = [
  { key: 'rebounds-threes', first: player('rebounds'), second: player('three_pointers_made'), ask: (a, b) => `Boards or bombs: more rebounds for ${a}, or more threes for ${b}?` },
  { key: 'assists-rebounds', first: player('assists'), second: player('rebounds'), ask: (a, b) => `Dimes or boards: more assists for ${a}, or more rebounds for ${b}?` },
  { key: 'free-throws-rebounds', first: player('free_throws_made'), second: player('rebounds'), ask: (a, b) => `Free throws or boards: does ${a} make more free throws than ${b} grabs rebounds?` },
  { key: 'free-throws-assists', first: player('free_throws_made'), second: player('assists'), ask: (a, b) => `At the line or on the pass: more free throws for ${a}, or more assists for ${b}?` },
  { key: 'assists-threes', first: player('assists'), second: player('three_pointers_made'), ask: (a, b) => `Pass or shoot: more assists for ${a}, or more threes for ${b}?` },
  { key: 'assists-team-blocks', first: player('assists'), second: team('blocks'), ask: (a, b) => `One passer, a whole team of shot blockers: more assists for ${a}, or more blocks for ${b}?` },
  { key: 'rebounds-team-threes', first: player('rebounds'), second: team('three_pointers_made'), ask: (a, b) => `One player's boards against a whole team's threes: ${a} or ${b}?` },
  { key: 'rebounds-team-steals', first: player('rebounds'), second: team('steals'), ask: (a, b) => `Grab it or swipe it: more rebounds for ${a}, or more steals for all of ${b}?` },
  { key: 'points-team-assists', first: player('points'), second: team('assists'), ask: (a, b) => `One star against teamwork: more points for ${a}, or more assists for all of ${b}?` },
  { key: 'points-team-free-throws', first: player('points'), second: team('free_throws_made'), ask: (a, b) => `One star or free throws: more points for ${a}, or more made free throws for all of ${b}?` },
  { key: 'team-half-threes-steals', first: team('three_pointers_made', 'H1'), second: team('steals'), ask: (a, b) => `Quick hands or hot hands: more threes for ${a} by halftime, or more steals for ${b} all game?` },
  { key: 'team-threes-assists', first: team('three_pointers_made'), second: team('assists'), ask: (a, b) => `Long shots or good sharing: more threes for ${a}, or more assists for ${b}?` },
];

const QUARTERS = { Q1: '1st', Q2: '2nd', Q3: '3rd', Q4: '4th' } as const;
const WOMENS_MATCHUPS: MatchupKind[] = [
  ...MATCHUPS,
  ...(Object.keys(QUARTERS) as Array<keyof typeof QUARTERS>).map((q): MatchupKind => ({
    key: `points-team-${q}`, first: player('points'), second: team('points', q),
    ask: (a, b) => `One star, one quarter: does ${a} score more all game than ${b} scores in the ${QUARTERS[q]} quarter?`,
  })),
];

const COLLEGE: Omit<LeagueRules, 'league' | 'name' | 'matchups'> = {
  sport: 'basketball',
  scoreMetric: 'points',
  homeAdvantage: 3,
  marginSpread: 12,
  // They play about twice a week, and less around the holidays
  daysBack: 40,
  minMinutes: 22,
  fameMetric: 'points',
  famePerMetric: 1.3,
  lastGameOnly: true,
  bySchool: true,
  isWanted: wantedGames(process.env.COLLEGE_GAMES),
  simple: {
    points: { minAverage: 10, ask: (who, n, rival) => `Will ${who} score ${n} or more against ${rival}?` },
    rebounds: { minAverage: 5, ask: (who, n, rival) => `Will ${who} grab ${n} or more rebounds against ${rival}?` },
    assists: { minAverage: 3.5, ask: (who, n, rival) => `Will ${who} hand out ${n} or more assists against ${rival}?` },
    three_pointers_made: { minAverage: 1.8, ask: (who, n, rival) => `Will ${who} hit ${n} or more threes against ${rival}?` },
  },
  easier: ['points'],
  fillers: { duel: { metric: 'points', ask: (a, b) => `Who scores more: ${a} or ${b}?` }, players: ['rebounds', 'assists', 'three_pointers_made', 'points'] },
};

export const MENS_COLLEGE: LeagueRules = { ...COLLEGE, league: 'mens-college-basketball', name: "Men's college basketball", matchups: MATCHUPS };
export const WOMENS_COLLEGE: LeagueRules = { ...COLLEGE, league: 'womens-college-basketball', name: "Women's college basketball", matchups: WOMENS_MATCHUPS };
