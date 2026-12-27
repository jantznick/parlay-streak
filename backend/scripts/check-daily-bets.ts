/**
 * Would the daily bets have been about a coin flip? Makes the bets of past games from only the results before
 * each game, and compares them with how the game ended. Uses the results the daily run has saved; no requests.
 *
 *   npm run check-daily-bets
 *
 * Limits: players who did not play that day are left out, because old injury lists are not kept.
 */
import { PrismaClient } from '@prisma/client';
import { RecentForm, makeBets, type BetDraft } from '../src/services/dailyBets/betRules';
import { DAYS_BACK } from '../src/services/dailyBets/dailyBets.service';
import type { FinishedGame } from '../src/services/sportsData';

const prisma = new PrismaClient();

function numberFor(p: any, game: FinishedGame): number {
  if (p.subject_type === 'TEAM') {
    const team = game.home.id === p.subject_id ? game.home : game.away;
    if (p.time_period === 'Q1') return team.quarters[0];
    if (p.time_period === 'H1') return team.quarters[0] + team.quarters[1];
    return team.points;
  }
  const player = game.players.find((x) => x.id === p.subject_id)! as any;
  return player[p.metric === 'three_pointers_made' ? 'threes' : p.metric];
}

/** 1: the first side or "over" won, 0: the other side, null: a tie */
function result({ config }: BetDraft, game: FinishedGame): number | null {
  const [left, right] =
    config.type === 'THRESHOLD'
      ? [numberFor(config.participant, game), config.threshold]
      : [numberFor(config.participant_1, game) - (config.spread?.value ?? 0), numberFor(config.participant_2, game)];
  return left === right ? null : left > right ? 1 : 0;
}

async function main() {
  const games = (await prisma.recentGame.findMany({ orderBy: { startTime: 'asc' } })).map((r) => r.data as unknown as FinishedGame);
  const seen: Array<{ kind: string; level: string; favorite: number; won: number | null }> = [];
  let gamesUsed = 0;
  for (const game of games) {
    const before = games.filter((g) => g.startTime < game.startTime && Date.parse(game.startTime) - Date.parse(g.startTime) < DAYS_BACK * 24 * 60 * 60 * 1000);
    if (before.length === 0) continue;
    const team = (id: string) => ({ id, name: id, short: id });
    const roster = (id: string) => game.players.filter((p) => p.teamId === id).map((p) => ({ id: p.id, name: p.name, available: true }));
    const bets = makeBets(
      { externalId: game.id, home: team(game.home.id), away: team(game.away.id), rosters: { home: roster(game.home.id), away: roster(game.away.id) } },
      new RecentForm(before)
    );
    if (bets.length > 0) gamesUsed++;
    for (const bet of bets) {
      const outcome = result(bet, game);
      const kind = bet.autoKey.startsWith('player') ? `${bet.autoKey.split(':')[2]} (${bet.level})` : bet.autoKey.split(':')[0];
      const favorite = Math.max(bet.chance, 1 - bet.chance);
      // Counted from the side the numbers lean to
      seen.push({ kind, level: bet.level, favorite, won: outcome === null ? null : bet.chance >= 0.5 ? outcome : 1 - outcome });
    }
  }

  const row = (label: string, list: typeof seen) => {
    const decided = list.filter((s) => s.won !== null);
    const pct = (value: number) => `${(100 * value).toFixed(0)}%`;
    console.log(
      label.padEnd(22), String(list.length).padStart(5), 'bets, the leaning side won',
      pct(decided.reduce((sum, s) => sum + s.won!, 0) / decided.length).padStart(4),
      '(expected', `${pct(decided.reduce((sum, s) => sum + s.favorite, 0) / decided.length)}),`, list.length - decided.length, 'ties'
    );
  };
  console.log(`${gamesUsed} games`);
  for (const level of ['even', 'easier']) row(`All "${level}"`, seen.filter((s) => s.level === level));
  for (const kind of [...new Set(seen.map((s) => s.kind))].sort()) row(kind, seen.filter((s) => s.kind === kind));
}

main().finally(() => prisma.$disconnect());
