/**
 * Would the daily bets have been about a coin flip? Makes the bets of past games from only the results before
 * each game, and compares them with how the game ended. Uses the results the daily run has saved; no requests.
 *
 *   npm run check-daily-bets
 *
 * Limits: players who did not play that day are left out, because old injury lists are not kept.
 */
import { PrismaClient } from '@prisma/client';
import { RecentForm, makeBets, type BetDraft, type LeagueRules } from '../src/services/dailyBets/betRules';
import { DAYS_BACK, LEAGUES } from '../src/services/dailyBets/dailyBets.service';
import { numberIn } from '../src/services/dailyBets/matchups';
import type { FinishedGame } from '../src/services/sportsData';

const prisma = new PrismaClient();

/** 1: the first side or "over" won, 0: the other side, null: a tie */
function result({ config }: BetDraft, game: FinishedGame): number | null {
  const [left, right] =
    config.type === 'THRESHOLD'
      ? [numberIn(game, config.participant)!, config.threshold]
      : [numberIn(game, config.participant_1)! + (config.spread?.direction === '+' ? 1 : -1) * (config.spread?.value ?? 0), numberIn(game, config.participant_2)!];
  return left === right ? null : left > right ? 1 : 0;
}

async function check(rules: LeagueRules) {
  const games = (await prisma.recentGame.findMany({ where: { league: rules.league }, orderBy: { startTime: 'asc' } })).map((r) => r.data as unknown as FinishedGame);
  const seen: Array<{ kind: string; level: string; favorite: number; won: number | null }> = [];
  let gamesUsed = 0;
  for (const game of games) {
    const before = games.filter((g) => g.startTime < game.startTime && Date.parse(game.startTime) - Date.parse(g.startTime) < DAYS_BACK * 24 * 60 * 60 * 1000);
    if (before.length === 0) continue;
    const team = (id: string) => ({ id, name: id, short: id });
    const roster = (id: string) => game.players.filter((p) => p.teamId === id).map((p) => ({ id: p.id, name: p.name, available: true }));
    const bets = makeBets(
      { externalId: game.id, home: team(game.home.id), away: team(game.away.id), rosters: { home: roster(game.home.id), away: roster(game.away.id) } },
      new RecentForm(before, rules)
    );
    if (bets.length > 0) gamesUsed++;
    for (const bet of bets) {
      const outcome = result(bet, game);
      const kind = bet.autoKey.startsWith('player') ? `${bet.autoKey.split(':')[2]} (${bet.level})` : bet.autoKey.startsWith('matchup') ? bet.autoKey.split(':')[1] : bet.autoKey.split(':')[0];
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
  console.log(`\n${rules.name}: ${gamesUsed} games`);
  for (const level of ['even', 'easier']) row(`All "${level}"`, seen.filter((s) => s.level === level));
  for (const kind of [...new Set(seen.map((s) => s.kind))].sort()) row(kind, seen.filter((s) => s.kind === kind));
}

async function main() {
  for (const rules of LEAGUES) await check(rules);
}

main().finally(() => prisma.$disconnect());
