/** What the daily bets of the NHL are made of. The numbers come from 212 games of December 2026. */
import type { LeagueRules } from './betRules';
import { player, team, type MatchupKind } from './matchups';

const PERIODS = { P1: '1st', P2: '2nd', P3: '3rd' } as const;
type Period = keyof typeof PERIODS;
const perPeriod = (make: (p: Period, ordinal: string) => MatchupKind) => (Object.keys(PERIODS) as Period[]).map((p) => make(p, PERIODS[p]));

const MATCHUPS: MatchupKind[] = [
  { key: 'shots-hits', first: player('shots'), second: player('hits'), ask: (a, b) => `Shoot or smash: more shots on goal for ${a}, or more hits for ${b}?` },
  { key: 'shots-blocks', first: player('shots'), second: player('blocked_shots'), ask: (a, b) => `Shoot it or eat it: more shots on goal for ${a}, or more blocked shots for ${b}?` },
  { key: 'hits-blocks', first: player('hits'), second: player('blocked_shots'), ask: (a, b) => `Bruises for everyone: more hits for ${a}, or more blocked shots for ${b}?` },
  { key: 'faceoffs-hits', first: player('faceoffs_won'), second: player('hits'), ask: (a, b) => `Quick hands or big shoulders: more faceoff wins for ${a}, or more hits for ${b}?` },
  { key: 'shots-team-takeaways', first: player('shots'), second: team('takeaways'), ask: (a, b) => `Fire away or steal away: more shots on goal for ${a}, or more takeaways for all of ${b}?` },
  { key: 'hits-team-takeaways', first: player('hits'), second: team('takeaways'), ask: (a, b) => `Crash or snatch: more hits for ${a}, or more takeaways for all of ${b}?` },
  { key: 'team-goals-shots', first: team('goals'), second: player('shots'), ask: (a, b) => `A whole team's goals or one man's shots: more goals for ${a} (a shootout win counts as one), or more shots on goal for ${b}?` },
  { key: 'team-goals-hits', first: team('goals'), second: player('hits'), ask: (a, b) => `Light the lamp or rattle the glass: more goals for ${a} (a shootout win counts as one), or more hits for ${b}?` },
  { key: 'team-goals-blocks', first: team('goals'), second: player('blocked_shots'), ask: (a, b) => `Goals or bruises: more goals for ${a} (a shootout win counts as one), or more blocked shots for ${b}?` },
  { key: 'faceoffs-team-blocks', first: player('faceoffs_won'), second: team('blocked_shots'), ask: (a, b) => `One man at the dot, a whole team in the way: more faceoff wins for ${a}, or more blocked shots for ${b}?` },
  ...perPeriod((p, nth) => ({ key: `faceoffs-team-shots-${p}`, first: player('faceoffs_won'), second: team('shots', p), ask: (a, b) => `One man, one period: does ${a} win more faceoffs all game than ${b} take shots in the ${nth} period?` })),
  ...perPeriod((p, nth) => ({ key: `faceoffs-team-hits-${p}`, first: player('faceoffs_won'), second: team('hits', p), ask: (a, b) => `Dot or boards: more faceoff wins all game for ${a}, or more hits for ${b} in the ${nth} period?` })),
  { key: 'team-saves-hits', first: team('saves'), second: team('hits'), ask: (a, b) => `Pads or shoulders: more saves for ${a}, or more hits for ${b}?` },
  { key: 'team-saves-faceoffs', first: team('saves'), second: team('faceoffs_won'), ask: (a, b) => `Glove or stick: more saves for ${a}, or more faceoff wins for ${b}?` },
  { key: 'team-shots-hits', first: team('shots'), second: team('hits'), ask: (a, b) => `Finesse or force: more shots on goal for ${a}, or more hits for ${b}?` },
  ...perPeriod((p, nth) => ({ key: `team-hits-shots-${p}`, first: team('hits', p), second: team('shots', p), ask: (a, b) => `Twenty wild minutes: in the ${nth} period, more hits for ${a} or more shots on goal for ${b}?` })),
];

export const NHL: LeagueRules = {
  sport: 'hockey',
  league: 'nhl',
  name: 'NHL',
  scoreMetric: 'goals',
  daysBack: 25,
  minMinutes: 14,
  // Goals and assists: under one and a half a game for the very best
  fameMetric: 'fame',
  famePerMetric: 18,
  matchups: MATCHUPS,
  // These came out lower than the ten games before, in both halves of 212 games
  shortfall: { blocked_shots: 0.27, shots: 0.12, hits: 0.05 },
  simple: {
    shots: { minAverage: 2.2, ask: (who, n, rival) => `Will ${who} put ${n} or more shots on goal against the ${rival}?` },
    hits: { minAverage: 2.2, ask: (who, n, rival) => `Will ${who} land ${n} or more hits against the ${rival}?` },
    faceoffs_won: { minAverage: 6, ask: (who, n, rival) => `Will ${who} win ${n} or more faceoffs against the ${rival}?` },
  },
  easier: ['shots', 'faceoffs_won', 'hits'],
  fillers: { players: ['shots', 'hits', 'faceoffs_won'] },
};
