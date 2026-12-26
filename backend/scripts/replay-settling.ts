/**
 * Replays past NBA days through the automatic settling rules. No database needed.
 *
 *   npm run replay-settling -- 2025-01-05 2025-01-25
 *
 * For every game it makes a winner bet and four over/under bets, settles them from the
 * game summary, and compares with the score on that day's scoreboard. Exits with 1 on a mismatch.
 */
import { ApiSportsService } from '../src/services/apiSports.service';
import { assessGame, findBetProblem, isAutoSettleGame, isSimpleBet, VOID_AFTER_MS } from '../src/services/autoSettleRules';
import { getSportConfig, resolveBet } from '../src/services/betResolution.service';
import { getWinningSide } from '../src/services/betSettlement.service';
import { logger } from '../src/utils/logger';

const print = console.log;
console.log = () => {}; // the resolver logs every step
logger.silent = true;

const DAY_MS = 24 * 60 * 60 * 1000;

const teamPoints = (id: string, name: string) => ({
  subject_type: 'TEAM' as const,
  subject_id: id,
  subject_name: name,
  metric: 'points',
  time_period: 'FULL_GAME' as const,
});

async function main() {
  const [from, to = from] = process.argv.slice(2);
  if (![from, to].every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date || ''))) {
    print('Usage: npm run replay-settling -- YYYY-MM-DD [YYYY-MM-DD]');
    process.exit(2);
  }

  const api = new ApiSportsService();
  const counts: Record<string, number> = {};
  let bets = 0;
  let mismatches = 0;

  for (let day = Date.parse(from); day <= Date.parse(to); day += DAY_MS) {
    const date = new Date(day).toISOString().slice(0, 10);
    for (const listed of await api.getGames('basketball', 'nba', date)) {
      const { home, away } = listed.teams;
      const game = {
        externalId: listed.externalId,
        sport: listed.sport,
        startTime: new Date(listed.timestamp * 1000),
        metadata: { league: listed.league, apiData: listed },
      };
      if (!isAutoSettleGame(game)) throw new Error(`Game ${listed.externalId} was not recognized as NBA`);

      const data = await api.getGameData('basketball', 'nba', listed.externalId);
      const now = new Date(Math.min(Date.now(), game.startTime.getTime() + VOID_AFTER_MS));
      const result = assessGame(data, game, now);
      counts[result.kind] = (counts[result.kind] || 0) + 1;

      const label = `${date} ${listed.externalId} ${away.abbreviation} @ ${home.abbreviation}`;
      if (result.kind !== 'final') {
        print(`${label}: ${result.kind} (${'reason' in result ? result.reason : result.status}), scoreboard says ${listed.status}`);
        if (listed.status === 'completed') mismatches++;
        continue;
      }
      print(`${label}: ${result.awayScore}-${result.homeScore}`);

      const homeScore = listed.scores.home!;
      const awayScore = listed.scores.away!;
      const homePoints = teamPoints(home.id, home.displayName);
      const awayPoints = teamPoints(away.id, away.displayName);
      const overUnder = (participant: typeof homePoints, threshold: number) =>
        ({ type: 'THRESHOLD' as const, participant, operator: 'OVER' as const, threshold });

      const checks = [
        {
          config: { type: 'COMPARISON' as const, participant_1: homePoints, participant_2: awayPoints, operator: 'GREATER_THAN' as const },
          expected: homeScore > awayScore ? 'participant_1' : 'participant_2',
        },
        { config: overUnder(homePoints, homeScore - 0.5), expected: 'over' },
        { config: overUnder(homePoints, homeScore + 0.5), expected: 'under' },
        { config: overUnder(awayPoints, awayScore - 0.5), expected: 'over' },
        { config: overUnder(awayPoints, awayScore), expected: null },
      ];
      for (const { config, expected } of checks) {
        bets++;
        const usable = isSimpleBet(config) && !findBetProblem(config, data);
        const resolution = usable ? resolveBet(config, data, getSportConfig('basketball')) : null;
        const actual = resolution?.resolved ? getWinningSide(config, resolution) : 'not settled';
        if (actual !== expected) {
          mismatches++;
          print(`  MISMATCH: expected ${expected}, got ${actual}: ${JSON.stringify(config)}`);
        }
      }
    }
  }

  print(`Games: ${JSON.stringify(counts)}. Bets checked: ${bets}. Mismatches: ${mismatches}.`);
  process.exit(mismatches ? 1 : 0);
}

main().catch((error) => {
  print(`Replay stopped: ${error.message}`);
  process.exit(1);
});
