/** Runs whole settling passes against a real, throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { checkEarlyResults, checkForCorrections, runAutoSettle } from '../src/services/autoSettle.service';
import { resolveBet, getSportConfig } from '../src/services/betResolution.service';
import { correctResult } from '../src/services/betCorrection.service';
import { settleBet } from '../src/services/betSettlement.service';
import { boxScoreLine, competitor, duringGame, endOfPeriod, fixture, gameFor, hoursAfterStart, line, overUnderBet, participant, setStatus, versus, winnerBet } from './helpers';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

const sourceOf = (...games: any[]) => {
  const calls: string[] = [];
  return {
    calls,
    async getGameData(_sport: string, _league: string, id: string) {
      calls.push(id);
      const found = games.find((g) => String(g.header.id) === id);
      if (!found) throw new Error('ESPN API returned 404');
      return found;
    },
  };
};

async function addGame(data: any) {
  return prisma.game.create({ data: gameFor(data) });
}

async function addBet(gameId: string, config: any, sides: string[] = []) {
  const bet = await prisma.bet.create({
    data: { gameId, betType: config.type, displayText: 'test', config },
  });
  const user = await prisma.user.findFirstOrThrow();
  for (const selectedSide of sides) {
    await prisma.userBetSelection.create({ data: { userId: user.id, betId: bet.id, selectedSide, status: 'locked' } });
  }
  return bet;
}

const readBet = (id: string) =>
  prisma.bet.findUniqueOrThrow({ where: { id }, include: { game: true, selections: true } });

const picks = (bet: Awaited<ReturnType<typeof readBet>>) =>
  Object.fromEntries(bet.selections.map((s) => [s.selectedSide, s.outcome]));

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
  await prisma.user.create({ data: { username: 'tester', email: 'tester@example.com' } });
});
after(async () => { if (url) await prisma.$disconnect(); });

test('settles winner and over/under bets and every pick on them', options, async () => {
  const data = fixture('final'); // home 104, away 107
  const game = await addGame(data);
  const winner = await addBet(game.id, winnerBet(data), ['participant_1', 'participant_2']);
  const under = await addBet(game.id, overUnderBet(data, 'home', 104.5), ['over', 'under']);
  const push = await addBet(game.id, overUnderBet(data, 'away', 107), ['over', 'under']);

  const summary = await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6));
  assert.equal(summary.settled, 3);

  const settledWinner = await readBet(winner.id);
  assert.equal(settledWinner.outcome, 'loss'); // the home team, participant 1, lost
  assert.deepEqual(picks(settledWinner), { participant_1: 'loss', participant_2: 'win' });
  assert.ok(settledWinner.selections.every((s) => s.status === 'resolved'));
  assert.equal(settledWinner.game.status, 'completed');
  assert.deepEqual([settledWinner.game.homeScore, settledWinner.game.awayScore], [104, 107]);
  assert.deepEqual(picks(await readBet(under.id)), { over: 'loss', under: 'win' });
  const settledPush = await readBet(push.id);
  assert.equal(settledPush.outcome, 'push');
  assert.deepEqual(picks(settledPush), { over: 'push', under: 'push' });
});

test('does not settle twice, from a second pass or from the button', options, async () => {
  const data = fixture('final');
  const game = await addGame(data);
  const config = winnerBet(data);
  const bet = await addBet(game.id, config, ['participant_1']);
  const source = sourceOf(data);
  const now = hoursAfterStart(data, 6);
  await runAutoSettle(prisma, source, now);
  const first = await readBet(bet.id);

  assert.equal((await runAutoSettle(prisma, source, now)).gamesChecked, 0);
  const resolution = resolveBet(config, data, getSportConfig('BASKETBALL'));
  assert.equal(await settleBet(prisma, bet.id, config, resolution), null);
  assert.deepEqual(await readBet(bet.id), first);
});

test('a postponed game is flagged first and voided a day later', options, async () => {
  const data = fixture('postponed');
  const game = await addGame(data);
  const bet = await addBet(game.id, winnerBet(data), ['participant_1', 'participant_2']);

  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 3));
  const held = await readBet(bet.id);
  assert.equal(held.outcome, 'pending');
  assert.equal(held.needsAdminResolution, true);
  assert.match(held.adminResolutionNotes || '', /postponed/);
  assert.equal(held.game.status, 'postponed');
  assert.equal(held.game.homeScore, null);
  assert.deepEqual(picks(held), { participant_1: null, participant_2: null });

  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 25));
  const voided = await readBet(bet.id);
  assert.equal(voided.outcome, 'void');
  assert.equal(voided.needsAdminResolution, false);
  assert.deepEqual(picks(voided), { participant_1: 'void', participant_2: 'void' });
});

test('a postponed game that is played after all is settled normally', options, async () => {
  const data = fixture('final');
  const game = await addGame(data);
  const bet = await addBet(game.id, winnerBet(data), ['participant_2']);
  const postponed = setStatus(fixture('final'), 'STATUS_POSTPONED', 'post', false);
  await runAutoSettle(prisma, sourceOf(postponed), hoursAfterStart(data, 1));
  assert.equal((await readBet(bet.id)).needsAdminResolution, true);
  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6));
  const settled = await readBet(bet.id);
  assert.equal(settled.needsAdminResolution, false);
  assert.deepEqual(picks(settled), { participant_2: 'win' });
});

test('a game that has not ended stays pending without a flag', options, async () => {
  const data = setStatus(fixture('final'), 'STATUS_IN_PROGRESS', 'in', false);
  const game = await addGame(data);
  const bet = await addBet(game.id, winnerBet(data), ['participant_1']);
  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 1));
  const saved = await readBet(bet.id);
  assert.equal(saved.outcome, 'pending');
  assert.equal(saved.needsAdminResolution, false);
  assert.equal(saved.game.status, 'in_progress');
});

test('a doubtful result is left unsettled with the reason', options, async () => {
  const data = fixture('final');
  const game = await addGame(data);
  const bet = await addBet(game.id, winnerBet(data), ['participant_1']);
  competitor(data, 'home').linescores[0].displayValue = '99';
  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6));
  const saved = await readBet(bet.id);
  assert.equal(saved.outcome, 'pending');
  assert.equal(saved.needsAdminResolution, true);
  assert.match(saved.adminResolutionNotes || '', /period scores/);
  assert.equal(saved.selections[0].outcome, null);
});

test('one failing game does not stop the others; it is flagged once overdue', options, async () => {
  const good = fixture('final');
  const bad = fixture('final-overtime');
  bad.header.competitions[0].date = good.header.competitions[0].date;
  const badBet = await addBet((await addGame(bad)).id, winnerBet(bad));
  const goodBet = await addBet((await addGame(good)).id, winnerBet(good));

  await runAutoSettle(prisma, sourceOf(good), hoursAfterStart(good, 6));
  assert.equal((await readBet(goodBet.id)).outcome, 'loss');
  assert.equal((await readBet(badBet.id)).needsAdminResolution, false);

  const later = sourceOf(good);
  await runAutoSettle(prisma, later, hoursAfterStart(good, 13));
  const flagged = await readBet(badBet.id);
  assert.equal(flagged.outcome, 'pending');
  assert.equal(flagged.needsAdminResolution, true);

  // Overdue games are asked about once an hour, not on every pass
  await runAutoSettle(prisma, later, hoursAfterStart(good, 13.1));
  assert.equal(later.calls.length, 1);
  await runAutoSettle(prisma, later, hoursAfterStart(good, 14));
  assert.equal(later.calls.length, 2);
});

const TATUM = '4065648'; // 24 points
const BROWN = '3917376'; // 25 points
const HORFORD = '3213'; // did not play

test('settles spreads, player and quarter bets; box score numbers wait 30 minutes', options, async () => {
  const data = fixture('final-overtime'); // Celtics 117 at Clippers 113
  const game = await addGame(data);
  const [home, away] = [participant('TEAM', '12'), participant('TEAM', '2')];
  const spread = await addBet(game.id, versus(home, away, { direction: '+', value: 4.5 }), ['participant_1', 'participant_2']);
  const quarter = await addBet(game.id, line(participant('TEAM', '2', 'points', 'Q1'), 33.5), ['over', 'under']);
  const player = await addBet(game.id, line(participant('PLAYER', TATUM), 23.5), ['over', 'under']);
  const playerQuarter = await addBet(game.id, line(participant('PLAYER', TATUM, 'points', 'Q1'), 9), ['over']);
  const absent = await addBet(game.id, line(participant('PLAYER', HORFORD), 5.5), ['over', 'under']);
  const end = new Date(data.meta.lastPlayWallClock).getTime();
  const minutesAfter = (minutes: number) => new Date(end + minutes * 60 * 1000);

  const early = await runAutoSettle(prisma, sourceOf(data), minutesAfter(29));
  assert.deepEqual([early.settled, early.waiting, early.voided, early.needsReview], [2, 3, 0, 0]);
  assert.deepEqual(picks(await readBet(spread.id)), { participant_1: 'win', participant_2: 'loss' });
  assert.deepEqual(picks(await readBet(quarter.id)), { over: 'loss', under: 'win' });
  assert.equal((await readBet(quarter.id)).resolvedAt?.toISOString(), '2025-01-23T04:02:51.000Z');
  assert.equal((await readBet(player.id)).outcome, 'pending');

  const later = await runAutoSettle(prisma, sourceOf(data), minutesAfter(30));
  assert.deepEqual([later.settled, later.waiting, later.voided], [2, 0, 1]);
  assert.deepEqual(picks(await readBet(player.id)), { over: 'win', under: 'loss' });
  assert.deepEqual(picks(await readBet(playerQuarter.id)), { over: 'push' });
  assert.deepEqual(picks(await readBet(absent.id)), { over: 'void', under: 'void' });
  assert.equal((await runAutoSettle(prisma, sourceOf(data), minutesAfter(60))).gamesChecked, 0);
});

test('a quarter bet is settled when the quarter is over, the rest after the game', options, async () => {
  const data = fixture('final-overtime');
  const game = await addGame(data);
  const home = competitor(data, 'home').team.id;
  const quarter = await addBet(game.id, line(participant('TEAM', home, 'points', 'Q1'), 34.5), ['over', 'under']);
  const player = await addBet(game.id, line(participant('PLAYER', TATUM, 'points', 'H1'), 0.5), ['over']);
  const whole = await addBet(game.id, winnerBet(data), ['participant_1']);
  const end = endOfPeriod(data, 1);
  const minutesAfter = (period: number, minutes: number) =>
    new Date(new Date(data.plays[endOfPeriod(data, period)].wallclock).getTime() + minutes * 60_000);
  const outcomes = async () => Promise.all([quarter, player, whole].map(async (bet) => (await readBet(bet.id)).outcome));

  await runAutoSettle(prisma, sourceOf(duringGame(data, end - 1)), minutesAfter(1, 0)); // not over yet
  await runAutoSettle(prisma, sourceOf(duringGame(data, end)), minutesAfter(1, 5)); // over, but a review can still come
  assert.deepEqual(await outcomes(), ['pending', 'pending', 'pending']);

  const pass = await runAutoSettle(prisma, sourceOf(duringGame(data, end + 2)), minutesAfter(1, 6)); // Q2 is on
  assert.deepEqual([pass.settled, pass.waiting, pass.needsReview], [1, 2, 0]);
  assert.deepEqual(await outcomes(), ['loss', 'pending', 'pending']);
  const saved = await readBet(quarter.id);
  assert.deepEqual([saved.resolvedAt, saved.game.status], [minutesAfter(1, 0), 'in_progress']);
  assert.deepEqual(picks(saved), { over: 'loss', under: 'win' });

  await runAutoSettle(prisma, sourceOf(duringGame(data, endOfPeriod(data, 2))), minutesAfter(2, 11)); // half-time
  assert.notEqual((await outcomes())[1], 'pending');
  assert.equal((await outcomes())[2], 'pending');
});

test('what cannot be read during the game waits for its end, not for the admin', options, async () => {
  const data = fixture('final-overtime');
  const game = await addGame(data);
  const bet = await addBet(game.id, line(participant('PLAYER', TATUM, 'points', 'Q1'), 0.5), ['over']);
  const play = endOfPeriod(data, 1) + 2;
  const at = new Date('2025-01-23T04:06:00Z');

  const behind = duringGame(data, play);
  boxScoreLine(behind, TATUM).stats[1] = '99'; // the box score is ahead of the play-by-play
  const benched = duringGame(data, play);
  boxScoreLine(benched, TATUM).stats[0] = '0'; // not on the court yet: he may not play at all
  const wrongScore = duringGame(data, play);
  competitor(wrongScore, 'home').linescores[0].displayValue = '33';
  for (const summary of [behind, benched, wrongScore]) {
    const pass = await runAutoSettle(prisma, sourceOf(summary), at);
    assert.deepEqual([pass.settled, pass.waiting, pass.needsReview], [0, 1, 0]);
    assert.equal((await readBet(bet.id)).needsAdminResolution, false);
  }
  assert.equal((await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6))).settled, 1);
});

test('a quarter result that is different at the end of the game is listed once and not changed', options, async () => {
  const data = fixture('final-overtime');
  const game = await addGame(data);
  const home = competitor(data, 'home').team.id;
  const bet = await addBet(game.id, line(participant('TEAM', home, 'points', 'Q1'), 34.5), ['over']);
  const same = await addBet(game.id, line(participant('TEAM', home, 'points', 'Q1'), 20.5), ['over']);
  const play = endOfPeriod(data, 1) + 2;
  await runAutoSettle(prisma, sourceOf(duringGame(data, play)), new Date('2025-01-23T04:06:00Z'));
  assert.equal((await readBet(bet.id)).outcome, 'loss');
  await prisma.bet.updateMany({ data: { lastFetchedAt: new Date('2025-01-23T04:06:00Z') } });

  assert.equal(await checkEarlyResults(prisma, sourceOf(duringGame(data, play + 50)), hoursAfterStart(data, 2)), 0);
  const changed = fixture('final-overtime');
  competitor(changed, 'home').linescores[0].displayValue = '35';
  competitor(changed, 'home').linescores[1].displayValue = '24';
  assert.equal(await checkEarlyResults(prisma, sourceOf(changed), hoursAfterStart(data, 6)), 1);
  const listed = await readBet(bet.id);
  assert.deepEqual([listed.outcome, listed.needsAdminResolution, listed.game.status, listed.game.homeScore], ['loss', true, 'completed', 113]);
  assert.match(listed.adminResolutionNotes || '', /then 34, now 35/);
  assert.equal((await readBet(same.id)).needsAdminResolution, false);
  const source = sourceOf(changed);
  assert.equal(await checkEarlyResults(prisma, source, hoursAfterStart(data, 8)), 0);
  assert.equal(source.calls.length, 0);
});

test('totals that do not add up after the game leave a settled quarter alone', options, async () => {
  const data = fixture('final-overtime');
  const game = await addGame(data);
  const bet = await addBet(game.id, line(participant('PLAYER', TATUM, 'points', 'Q1'), 0.5), ['over']);
  const judged = await addBet(game.id, line(participant('PLAYER', TATUM, 'rebounds', 'Q1'), 0.5), []);
  const end = endOfPeriod(data, 1);
  await runAutoSettle(prisma, sourceOf(duringGame(data, end + 2)), new Date(new Date(data.plays[end].wallclock).getTime() + 6 * 60_000));
  const settled = await readBet(bet.id);
  assert.notEqual(settled.outcome, 'pending');
  // The scorer may still give a rebound to someone else
  assert.equal((await readBet(judged.id)).outcome, 'pending');
  await prisma.bet.updateMany({ data: { lastFetchedAt: null } });
  const broken = fixture('final-overtime');
  broken.boxscore.players = [];
  assert.equal(await checkEarlyResults(prisma, sourceOf(broken), hoursAfterStart(data, 6)), 0);
  assert.equal((await readBet(bet.id)).needsAdminResolution, false);
  assert.equal((await readBet(bet.id)).outcome, settled.outcome);
});

test('an NHL game is asked for as hockey and settled the same way', options, async () => {
  const data = fixture('nhl-shootout');
  const saved = gameFor(data);
  const game = await prisma.game.create({
    data: { ...saved, sport: 'HOCKEY', metadata: { ...saved.metadata, league: { id: 'nhl' } }, status: 'scheduled' } as any,
  });
  const [home, away] = (['home', 'away'] as const).map((side) => String(competitor(data, side).team.id));
  const winner = await addBet(game.id, versus(participant('TEAM', home, 'goals'), participant('TEAM', away, 'goals')), []);
  const hits = await addBet(game.id, versus(participant('TEAM', home, 'hits'), participant('TEAM', away, 'saves'), { direction: '+', value: 0.5 }), []);
  const scratched = await addBet(game.id, line(participant('PLAYER', '1', 'shots'), 1.5), []);
  const asked: string[] = [];
  const source = { getGameData: async (sport: string, league: string) => { asked.push(`${sport} ${league}`); return data; } };
  await runAutoSettle(prisma, source, hoursAfterStart(data, 6));
  assert.deepEqual(asked, ['HOCKEY nhl']);
  assert.equal((await readBet(winner.id)).outcome, competitor(data, 'home').winner ? 'win' : 'loss');
  assert.ok(['win', 'loss'].includes((await readBet(hits.id)).outcome));
  assert.equal((await readBet(scratched.id)).outcome, 'void');
});

test('a number corrected after settling is listed once and changes no result', options, async () => {
  const data = fixture('final-overtime');
  const game = await addGame(data);
  const bet = await addBet(game.id, line(participant('PLAYER', TATUM), 23.5), ['over']);
  const other = await addBet(game.id, line(participant('PLAYER', BROWN), 20.5), ['over']);
  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6));
  await prisma.bet.updateMany({ data: { lastFetchedAt: hoursAfterStart(data, 6) } });

  const corrected = fixture('final-overtime');
  boxScoreLine(corrected, TATUM).stats[1] = '23';
  boxScoreLine(corrected, BROWN).stats[1] = '26';
  const source = sourceOf(corrected);
  assert.equal(await checkForCorrections(prisma, source, hoursAfterStart(data, 20)), 0);
  assert.equal(source.calls.length, 0); // not yet

  assert.equal(await checkForCorrections(prisma, sourceOf(), hoursAfterStart(data, 37)), 0); // ESPN fails
  assert.equal(await checkForCorrections(prisma, source, hoursAfterStart(data, 37.5)), 0); // tried again after an hour
  assert.equal(source.calls.length, 0);
  assert.equal(await checkForCorrections(prisma, source, hoursAfterStart(data, 38.5)), 1);

  const listed = await readBet(bet.id);
  assert.equal(listed.outcome, 'win');
  assert.deepEqual(picks(listed), { over: 'win' });
  assert.equal(listed.needsAdminResolution, true);
  assert.match(listed.adminResolutionNotes || '', /then 24, now 23/);
  assert.equal((await readBet(other.id)).needsAdminResolution, false);

  assert.equal(await checkForCorrections(prisma, source, hoursAfterStart(data, 60)), 0);
  assert.equal(source.calls.length, 1);
});

test('a bet an admin has corrected is not compared with ESPN again', options, async () => {
  const data = fixture('final-overtime');
  const bet = await addBet((await addGame(data)).id, line(participant('PLAYER', TATUM), 23.5), ['over']);
  await runAutoSettle(prisma, sourceOf(data), hoursAfterStart(data, 6));
  const settledAt = (await readBet(bet.id)).resolvedAt;
  const admin = { id: 'a', username: 'boss' };
  await correctResult(prisma, bet.id, { result: 'void', reason: 'x', admin }, hoursAfterStart(data, 7));
  await correctResult(prisma, bet.id, { result: 'under', reason: 'y', admin }, hoursAfterStart(data, 8));

  const source = sourceOf(data);
  assert.equal(await checkForCorrections(prisma, source, hoursAfterStart(data, 40)), 0);
  assert.equal(source.calls.length, 0);
  const saved = await readBet(bet.id);
  assert.deepEqual([saved.outcome, picks(saved)], ['loss', { over: 'loss' }]);
  assert.deepEqual(saved.resolvedAt, settledAt);
});

test('event bets and other leagues are not touched', options, async () => {
  const data = fixture('final');
  const game = await addGame(data);
  const event = await addBet(game.id, { type: 'EVENT', event_type: 'GAME_GOES_TO_OT' });
  const wnba = fixture('final-overtime');
  const wnbaGame = await prisma.game.create({
    data: { ...gameFor(wnba), metadata: { ...gameFor(wnba).metadata, league: { id: 'wnba' } } },
  });
  const wnbaBet = await addBet(wnbaGame.id, winnerBet(wnba));

  const source = sourceOf(data, wnba);
  await runAutoSettle(prisma, source, hoursAfterStart(wnba, 6));
  assert.equal(source.calls.length, 0);
  assert.equal((await readBet(event.id)).outcome, 'pending');
  assert.equal((await readBet(wnbaBet.id)).outcome, 'pending');
});
