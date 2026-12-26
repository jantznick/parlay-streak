/**
 * Replays past NBA days with made-up players: bets, parlays, insurance and streaks, start to finish.
 * ERASES the games and users in TEST_DATABASE_URL, so give it a throwaway database.
 *
 *   TEST_DATABASE_URL=postgresql://... npm run replay-parlays -- 2025-01-05 2025-01-25
 *
 * It plays the days twice, once with results arriving in order and once with games settled in a
 * random order, and compares every streak with a separate calculation from the scoreboard scores.
 * Exits with 1 on a mismatch.
 */
import { PrismaClient } from '@prisma/client';
import { ApiSportsService } from '../src/services/apiSports.service';
import { runAutoSettle } from '../src/services/autoSettle.service';
import { applySettledResults, buyInsurance } from '../src/services/streak.service';
import { logger } from '../src/utils/logger';

const print = console.log;
console.log = () => {}; // the resolver logs every step
logger.silent = true;

const HOUR = 60 * 60 * 1000;
const PLAYERS = 40;
const VALUES = [0, 1, 2, 4, 8, 16];

/** Small repeatable random generator, so a failure can be replayed. */
function randomFrom(seed: number) {
  return (max: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * max);
  };
}

interface Leg { betId: string; side: string; outcome: string; end: number }
interface Play { player: number; id: string; insuredCost: number; madeAt: number; legs: Leg[] }

/** The published rules, written separately from the app's code: walk through time and keep score. */
function expectedStreak(plays: Play[]): number {
  const moments: Array<{ time: number; madeAt: number; apply: (streak: number) => number }> = [];
  for (const play of plays) {
    const counted = play.legs.filter((leg) => leg.outcome !== 'void' && leg.outcome !== 'push');
    if (counted.length === 0) continue; // void: any insurance is given back
    const cost = play.insuredCost;
    if (cost) moments.push({ time: play.madeAt, madeAt: play.madeAt, apply: (s) => (s > cost ? s - cost : 0) });
    const allHit = counted.every((leg) => leg.outcome === 'win');
    moments.push({
      time: Math.max(...counted.map((leg) => leg.end)),
      madeAt: play.madeAt,
      apply: (s) => (allHit ? s + VALUES[counted.length] : cost ? s : 0),
    });
  }
  moments.sort((a, b) => a.time - b.time || a.madeAt - b.madeAt);
  return moments.reduce((streak, moment) => moment.apply(streak), 0);
}

async function main() {
  const [from, to = from] = process.argv.slice(2);
  const url = process.env.TEST_DATABASE_URL;
  if (!url || ![from, to].every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || ''))) {
    print('Usage: TEST_DATABASE_URL=... npm run replay-parlays -- YYYY-MM-DD [YYYY-MM-DD]');
    process.exit(2);
  }
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const api = new ApiSportsService();

  const listed: any[] = [];
  const summaries = new Map<string, any>();
  for (let day = Date.parse(from); day <= Date.parse(to); day += 24 * HOUR) {
    for (const game of await api.getGames('basketball', 'nba', new Date(day).toISOString().slice(0, 10))) {
      listed.push(game);
      summaries.set(game.externalId, await api.getGameData('basketball', 'nba', game.externalId));
    }
  }
  const source = { getGameData: async (_sport: string, _league: string, id: string) => summaries.get(id) };

  let mismatches = 0;
  for (const shuffled of [false, true]) {
    const random = randomFrom(423);
    await prisma.game.deleteMany();
    await prisma.user.deleteMany();
    const users = [];
    for (let i = 0; i < PLAYERS; i++) {
      users.push(await prisma.user.create({ data: { username: `player${i}`, email: `player${i}@example.com` } }));
    }

    // Three bets per game: the winner, the home team's total and one exactly on the away team's score
    const legsByDay = new Map<string, Array<Leg & { start: number; other: string; otherOutcome: string }>>();
    const gameIds: string[] = [];
    for (const g of listed) {
      const start = g.timestamp * 1000;
      const game = await prisma.game.create({
        data: {
          externalId: g.externalId, sport: g.sport, homeTeam: g.teams.home.displayName, awayTeam: g.teams.away.displayName,
          startTime: new Date(start), metadata: { league: g.league, apiData: { teams: g.teams } },
        },
      });
      gameIds.push(game.id);
      const played = g.status === 'completed';
      const end = played ? Date.parse(summaries.get(g.externalId).meta.lastPlayWallClock) : start;
      const team = (t: any) => ({ subject_type: 'TEAM', subject_id: t.id, subject_name: t.displayName, metric: 'points', time_period: 'FULL_GAME' });
      const { home, away } = g.scores;
      const add = async (config: any, sides: [string, string], firstWins: boolean | null) => {
        const bet = await prisma.bet.create({ data: { gameId: game.id, betType: config.type, displayText: 'replay', config } });
        const day = new Date(start - 8 * HOUR).toISOString().slice(0, 10);
        const flat = !played ? 'void' : firstWins === null ? 'push' : null;
        legsByDay.set(day, [...(legsByDay.get(day) || []), {
          betId: bet.id, start, end, side: sides[0], other: sides[1],
          outcome: flat ?? (firstWins ? 'win' : 'loss'), otherOutcome: flat ?? (firstWins ? 'loss' : 'win'),
        }]);
      };
      await add({ type: 'COMPARISON', participant_1: team(g.teams.home), participant_2: team(g.teams.away), operator: 'GREATER_THAN' }, ['participant_1', 'participant_2'], home > away);
      await add({ type: 'THRESHOLD', participant: team(g.teams.home), operator: 'OVER', threshold: 112.5 }, ['over', 'under'], home > 112.5);
      await add({ type: 'THRESHOLD', participant: team(g.teams.away), operator: 'OVER', threshold: played ? away : 110 }, ['over', 'under'], null);
    }

    const plays: Play[] = [];
    const insured = new Set<number>();
    for (const [day, legs] of legsByDay) {
      for (let player = 0; player < PLAYERS; player++) {
        for (let n = 1 + random(3); n > 0; n--) {
          const size = Math.min(1 + random(5), legs.length);
          // Picks lean toward winners, or no streak would ever get anywhere
          const chosen = [...legs].sort(() => random(3) - 1).slice(0, size).map((leg) =>
            random(10) < 7 === (leg.outcome === 'win')
              ? leg
              : { ...leg, side: leg.other, outcome: leg.otherOutcome });
          const madeAt = Math.min(...chosen.map((leg) => leg.start)) - HOUR - plays.length;
          const parlay = size === 1 ? null : await prisma.parlay.create({
            data: { userId: users[player].id, betCount: size, parlayValue: VALUES[size], status: 'locked', createdAt: new Date(madeAt) },
          });
          for (const leg of chosen) {
            await prisma.userBetSelection.create({
              data: { userId: users[player].id, betId: leg.betId, selectedSide: leg.side, parlayId: parlay?.id, createdAt: new Date(madeAt) },
            });
          }
          // One insured parlay per player: buying another depends on the unlock rule, which has its own tests
          let insuredCost = 0;
          if (parlay && size >= 4 && !insured.has(player)) {
            insured.add(player);
            insuredCost = size === 4 ? 3 : 5;
            await buyInsurance(prisma, parlay.id, users[player].id, () => insuredCost, new Date(madeAt));
          }
          plays.push({ player, id: `${day}/${player}/${n}`, insuredCost, madeAt, legs: chosen });
        }
      }
    }

    if (shuffled) {
      // Hide games by moving them out of reach, then let them in one at a time in random order
      const starts = new Map((await prisma.game.findMany()).map((g) => [g.id, g.startTime]));
      await prisma.game.updateMany({ data: { startTime: new Date('2100-01-01') } });
      const now = new Date(Date.parse(to) + 72 * HOUR);
      for (const id of [...gameIds].map((id) => [random(1e9), id] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1])) {
        await prisma.game.update({ where: { id }, data: { startTime: starts.get(id) } });
        await runAutoSettle(prisma, source, now);
        await applySettledResults(prisma);
      }
    } else {
      // Jump from one game's end to the next. The summaries are final, so only ended games are let in.
      const ends = new Map<string, number>();
      const games = await prisma.game.findMany();
      for (const g of games) {
        const summary = summaries.get(g.externalId!);
        ends.set(g.id, summary.meta?.lastPlayWallClock ? Date.parse(summary.meta.lastPlayWallClock) + HOUR : +g.startTime + 25 * HOUR);
      }
      await prisma.game.updateMany({ data: { startTime: new Date('2100-01-01') } });
      for (const g of [...games].sort((a, b) => ends.get(a.id)! - ends.get(b.id)!)) {
        await prisma.game.update({ where: { id: g.id }, data: { startTime: g.startTime } });
        await runAutoSettle(prisma, source, new Date(ends.get(g.id)!));
        await applySettledResults(prisma);
      }
    }

    const open = await prisma.parlay.count({ where: { status: { in: ['building', 'locked'] } } });
    const byStatus = await prisma.parlay.groupBy({ by: ['status'], _count: true });
    if (open > 0) mismatches += open;
    let highest = 0;
    for (const [player, user] of users.entries()) {
      const actual = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      const expected = expectedStreak(plays.filter((play) => play.player === player));
      highest = Math.max(highest, actual.longestStreak);
      if (actual.currentStreak !== expected) {
        mismatches++;
        print(`  MISMATCH player${player}: expected ${expected}, got ${actual.currentStreak}`);
      }
    }
    const again = await applySettledResults(prisma);
    if (again.parlaysFinished || again.singlesCounted) mismatches++;
    print(
      `${shuffled ? 'Random order' : 'In order'}: ${listed.length} games, ${plays.length} plays, ${insured.size} insured, parlays ` +
      `${byStatus.map((s) => `${s._count} ${s.status}`).join(', ')}. Highest streak ${highest}. Mismatches so far: ${mismatches}.`
    );
  }

  await prisma.$disconnect();
  process.exit(mismatches ? 1 : 0);
}

main().catch((error) => {
  print(`Replay stopped: ${error.message}`);
  process.exit(1);
});
