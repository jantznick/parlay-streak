/**
 * Replays past NBA days through the automatic settling rules. No database needed.
 *
 *   npm run replay-settling -- 2025-01-05 2025-01-25
 *
 * For every game it makes winner, spread, over/under, quarter and player points bets and settles them
 * from the game summary. Winner, spread and full-game bets are compared with that day's scoreboard;
 * quarter and player bets with the scoring plays, which ESPN lists separately. Exits with 1 on a mismatch.
 * Bets on players who did not play, or that are left for a person, are counted apart.
 */
import { ApiSportsService } from '../src/services/apiSports.service';
import { assessGame, checkBet, isAutoSettleBet, isAutoSettleGame, VOID_AFTER_MS } from '../src/services/autoSettleRules';
import { getSportConfig, resolveBet } from '../src/services/betResolution.service';
import { getWinningSide } from '../src/services/betSettlement.service';
import { logger } from '../src/utils/logger';
import { getBoxScorePlayers } from '@shared/config/sports/basketball';
import type { TimePeriod } from '@shared/types/bets';

const print = console.log;
console.log = () => {}; // the resolver logs every step
logger.silent = true;

const DAY_MS = 24 * 60 * 60 * 1000;

const points = (subject_type: 'TEAM' | 'PLAYER', id: string, name: string, time_period: TimePeriod = 'FULL_GAME') => ({
  subject_type,
  subject_id: id,
  subject_name: name,
  metric: 'points',
  time_period,
});

/**
 * Points from the scoring plays: "team <id> 1" for a team's 1st quarter, "player <id>" for a player's game.
 * Not from the plays' running score: that can stay wrong for a while after a corrected basket.
 */
function countScoringPlays(plays: any[]): Record<string, number> {
  const counted: Record<string, number> = {};
  for (const play of plays.filter((p) => p.scoringPlay)) {
    for (const key of [`team ${play.team?.id} ${play.period.number}`, `player ${play.participants?.[0]?.athlete?.id}`]) {
      counted[key] = (counted[key] || 0) + play.scoreValue;
    }
  }
  return counted;
}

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
  let notSettled = 0;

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
      const homePoints = points('TEAM', home.id, home.displayName);
      const awayPoints = points('TEAM', away.id, away.displayName);
      const overUnder = (participant: typeof homePoints, threshold: number) =>
        ({ type: 'THRESHOLD' as const, participant, operator: 'OVER' as const, threshold });

      const spread = (value: number) => ({
        type: 'COMPARISON' as const, participant_1: homePoints, participant_2: awayPoints, operator: 'GREATER_THAN' as const,
        spread: { direction: value < 0 ? '-' as const : '+' as const, value: Math.abs(value) },
      });

      const checks: Array<{ config: any; expected: string | null; mayBeLeft?: boolean }> = [
        { config: spread(awayScore - homeScore + 0.5), expected: 'participant_1' },
        { config: spread(awayScore - homeScore - 0.5), expected: 'participant_2' },
        {
          config: { type: 'COMPARISON' as const, participant_1: homePoints, participant_2: awayPoints, operator: 'GREATER_THAN' as const },
          expected: homeScore > awayScore ? 'participant_1' : 'participant_2',
        },
        { config: overUnder(homePoints, homeScore - 0.5), expected: 'over' },
        { config: overUnder(homePoints, homeScore + 0.5), expected: 'under' },
        { config: overUnder(awayPoints, awayScore - 0.5), expected: 'over' },
        { config: overUnder(awayPoints, awayScore), expected: null },
      ];
      const scored = countScoringPlays(data.plays || []);
      for (const quarter of [1, 2, 3, 4]) {
        const period = `Q${quarter}` as TimePeriod;
        checks.push(
          { config: overUnder(points('TEAM', home.id, home.displayName, period), scored[`team ${home.id} ${quarter}`] - 0.5), expected: 'over' },
          { config: overUnder(points('TEAM', away.id, away.displayName, period), scored[`team ${away.id} ${quarter}`] + 0.5), expected: 'under' },
        );
      }
      for (const player of getBoxScorePlayers(data)) {
        const bet = points('PLAYER', player.id, player.id);
        checks.push(
          { config: overUnder(bet, (scored[`player ${player.id}`] || 0) - 0.5), expected: 'over', mayBeLeft: true },
          { config: overUnder(bet, (scored[`player ${player.id}`] || 0) + 0.5), expected: 'under', mayBeLeft: true },
        );
      }
      for (const { config, expected, mayBeLeft } of checks) {
        bets++;
        const usable = isAutoSettleBet(config) && checkBet(config, data).kind === 'ok';
        const resolution = usable ? resolveBet(config, data, getSportConfig('basketball')) : null;
        const actual = resolution?.resolved ? getWinningSide(config, resolution) : 'not settled';
        if (actual === 'not settled' && mayBeLeft) {
          notSettled++;
        } else if (actual !== expected) {
          mismatches++;
          print(`  MISMATCH: expected ${expected}, got ${actual}: ${JSON.stringify(config)}`);
        }
      }
    }
  }

  print(`Games: ${JSON.stringify(counts)}. Bets checked: ${bets}. Players not settled: ${notSettled}. Mismatches: ${mismatches}.`);
  process.exit(mismatches ? 1 : 0);
}

main().catch((error) => {
  print(`Replay stopped: ${error.message}`);
  process.exit(1);
});
