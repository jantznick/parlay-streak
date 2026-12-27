/** Two real college games, cut down to what settling reads: a men's game with overtime and a women's game. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MENS_COLLEGE_CONFIG, WOMENS_COLLEGE_CONFIG } from '@shared/config/sports/collegeBasketball';
import { assessGame, canSettleDuringGame, checkBet, leagueOf, rulesOf } from '../src/services/autoSettleRules';
import { getSportConfig, resolveBet } from '../src/services/betResolution.service';
import { makeBets, RecentForm } from '../src/services/dailyBets/betRules';
import { MENS_COLLEGE, wantedGames, WOMENS_COLLEGE } from '../src/services/dailyBets/college';
import { numberIn } from '../src/services/dailyBets/matchups';
import { ApiSportsService } from '../src/services/apiSports.service';
import { toFinishedGame } from '../src/services/sportsData/espn';
import { competitor, fixture, gameFor, hoursAfterStart, line, participant, setStatus } from './helpers';

const MEN = 'mens-college-basketball';
const WOMEN = 'womens-college-basketball';
const LEAGUES = [
  { key: MEN, file: 'mens-college-overtime', config: MENS_COLLEGE_CONFIG, rules: MENS_COLLEGE },
  { key: WOMEN, file: 'womens-college', config: WOMENS_COLLEGE_CONFIG, rules: WOMENS_COLLEGE },
] as const;
const saved = (data: any, league: string) => {
  const game = gameFor(data);
  return { ...game, metadata: { ...game.metadata, league: { id: league } } };
};
const id = (data: any, side: 'home' | 'away') => String(competitor(data, side).team.id);

test('a college game is read by the rules of its league, an NBA game by those of its sport', () => {
  for (const { key, file, config } of LEAGUES) {
    const data = fixture(file);
    const game = saved(data, key);
    assert.equal(leagueOf(game)?.league, key);
    assert.equal(getSportConfig(rulesOf(game)), config);
    assert.equal(assessGame(data, game, hoursAfterStart(data, 24)).kind, 'final');
  }
  const nba = fixture('final-overtime');
  assert.equal(getSportConfig(rulesOf(gameFor(nba))).sport_key, 'basketball');
  // Two halves are not a whole NBA game
  const men = fixture('mens-college-overtime');
  assert.equal(assessGame(men, gameFor(men), hoursAfterStart(men, 24)).kind, 'uncertain');
});

test('the men play halves: the 1st is half of the game, overtime is the third period', () => {
  const data = fixture('mens-college-overtime');
  const { box } = MENS_COLLEGE_CONFIG;
  const scores = competitor(data, 'home').linescores.map((l: any) => Number(l.displayValue));
  const points = (period: any) => box.getStat('points')(data, id(data, 'home'), 'TEAM', period);
  assert.deepEqual([points('H1'), points('H2'), points('OT')], scores);
  assert.equal(points('Q1'), null);
  const finished = toFinishedGame(data, 'basketball', MEN)!;
  assert.equal(numberIn(finished, participant('TEAM', id(data, 'home'), 'points', 'H1')), scores[0]);
});

test('rebounds no player gets do not make a box score wrong, a changed number does', () => {
  for (const { file, config } of LEAGUES) {
    const data = fixture(file);
    for (const metric of ['points', 'rebounds', 'assists', 'steals', 'blocks', 'three_pointers_made', 'free_throws_made']) {
      assert.ok(config.box.addsUp(data, metric), `${file} ${metric}`);
    }
    const table = data.boxscore.players[0].statistics[0];
    const player = table.athletes.find((a: any) => a.stats.length > 0);
    player.stats[table.keys.indexOf('rebounds')] = String(Number(player.stats[table.keys.indexOf('rebounds')]) + 1);
    assert.equal(config.box.addsUp(data, 'rebounds'), false);
    assert.equal(checkBet(line(participant('PLAYER', player.athlete.id, 'rebounds'), 1.5), data, config.sport_key).kind, 'problem');
  }
});

test('someone who is not in a complete box score did not play', () => {
  const data = fixture('womens-college');
  const pick = line(participant('PLAYER', '1', 'points'), 9.5);
  assert.equal(checkBet(pick, data, WOMEN).kind, 'void');
  data.boxscore.players[0].statistics[0].athletes = [];
  assert.equal(checkBet(pick, data, WOMEN).kind, 'problem');
});

test("a men's 1st half pick is settled at halftime, once the 2nd half has started", () => {
  const data = fixture('mens-college-overtime');
  const end = data.plays.findIndex((p: any) => p.type.id === '412' && p.period.number === 1);
  const pick = line(participant('TEAM', id(data, 'home'), 'points', 'H1'), 10.5);
  const now = new Date(new Date(data.plays[end].wallclock).getTime() + 60_000);
  setStatus(data, 'STATUS_IN_PROGRESS', 'in', false);
  data.plays = data.plays.slice(0, end + 1);
  for (const side of ['home', 'away'] as const) competitor(data, side).linescores.length = 1;
  assert.equal(canSettleDuringGame(pick, data, saved(data, MEN), now), false);
  data.plays.push({ type: { id: '558' }, period: { number: 2 }, participants: [] });
  assert.equal(canSettleDuringGame(pick, data, saved(data, MEN), now), true);
});

test('which games get picks is a setting', () => {
  const both = wantedGames(undefined);
  assert.deepEqual([0, 1, 2].map((rankedTeams) => both({ rankedTeams })), [false, false, true]);
  assert.deepEqual([0, 1, 2].map((rankedTeams) => wantedGames('one-ranked')({ rankedTeams })), [false, true, true]);
  assert.deepEqual([0, 1, 2].map((rankedTeams) => wantedGames('off')({ rankedTeams })), [false, false, false]);
});

test('the schedule says which teams are ranked, and an unranked one has no rank', () => {
  const team = (homeAway: string, current?: number) => ({
    homeAway, team: { id: homeAway, name: 'Tigers', location: 'Town', displayName: 'Town Tigers' }, ...(current === undefined ? {} : { curatedRank: { current } }),
  });
  const read = (home: any, away: any) =>
    (new ApiSportsService() as any).transformEspnResponse(
      { leagues: [{ id: MEN, events: [{ id: '1', competitions: [{ startDate: '2027-01-02T17:00Z', competitors: [home, away] }] }] }] }, 'basketball', MEN
    )[0].teams;
  const college = read(team('home', 7), team('away', 99));
  assert.deepEqual([college.home.school, college.home.rank, college.away.school, college.away.rank], ['Town', 7, 'Town', undefined]);
  assert.equal('school' in read(team('home'), team('away')).home, false);
});

test('the daily picks: matchups in the words of a school, only players of the last game, settled by the same numbers', () => {
  for (const { key, file, config, rules } of LEAGUES) {
    const data = fixture(file);
    const real = toFinishedGame(data, 'basketball', key)!;
    const absent = [...real.players].filter((p) => p.teamId === real.home.id).sort((a, b) => b.numbers.points - a.numbers.points)[0].id;
    const past = Array.from({ length: 8 }, (_, i) => ({
      ...real, id: `p${i}`, startTime: `2026-12-${10 + i}T00:00:00.000Z`,
      players: real.players
        .filter((p) => i < 7 || p.id !== absent)
        .map((p) => ({ ...p, numbers: Object.fromEntries(Object.entries(p.numbers).map(([k, v], j) => [k, v + ((i + j) % 3)])) })),
    }));
    const team = (side: 'home' | 'away') => ({ id: real[side].id, name: `${side} tigers`, short: side === 'home' ? 'Duke' : 'Iowa', isPlace: true });
    const rosterOf = (side: 'home' | 'away') => real.players.filter((p) => p.teamId === real[side].id).map((p) => ({ id: p.id, name: p.name, available: true }));
    const form = new RecentForm(past, rules);
    let checked = 0;
    for (let i = 0; i < 20; i++) {
      const bets = makeBets({ externalId: `c${i}`, home: team('home'), away: team('away'), rosters: { home: rosterOf('home'), away: rosterOf('away') } }, form);
      for (const { config: pick, displayText, autoKey } of bets) {
        assert.ok(!autoKey.includes('winner') && !JSON.stringify(pick).includes(`"${absent}"`), displayText);
        assert.ok(!/the (Duke|Iowa)|undefined/i.test(displayText), displayText);
        if (!autoKey.startsWith('matchup')) continue;
        const { participant_1: a, participant_2: b, spread } = pick as any;
        assert.deepEqual(checkBet(pick, data, key), { kind: 'ok' });
        const margin = numberIn(real, a)! - numberIn(real, b)! + (spread.direction === '+' ? spread.value : -spread.value);
        assert.equal(resolveBet(pick, data, config).outcome, margin > 0 ? 'win' : 'loss');
        checked++;
      }
    }
    assert.ok(checked >= 10, `${key}: ${checked} checked`);
  }
});
