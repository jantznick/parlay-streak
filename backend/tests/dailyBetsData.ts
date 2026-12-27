/** A made-up league of six teams that have played each other for three weeks. The same every time. */
import type { FinishedGame, RosterPlayer } from '../src/services/sportsData';
import { addDays } from '../src/services/dailyBets/easternDay';

export const PLAYERS_PER_TEAM = 8;
const TEAMS = ['1', '2', '3', '4', '5', '6'];

let seed = 1;
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const around = (middle: number, spread: number) => Math.max(0, Math.round(middle + (random() - 0.5) * 2 * spread));

export function game(id: string, day: string, home: string, away: string, homePoints: number, awayPoints: number): FinishedGame {
  const team = (teamId: string, score: number) => {
    const periods = [0, 1, 2].map(() => around(score / 4, 6));
    const count = (middle: number, spread: number) => ({ FULL_GAME: around(middle, spread), H1: around(middle / 2, spread / 2), Q1: around(middle / 4, spread / 3) });
    const counts = {
      assists: count(26, 6), three_pointers_made: count(13, 5), steals: count(8, 4), blocks: count(5, 3), turnovers: count(13, 5), rebounds: count(44, 8),
    };
    return { id: teamId, score, periods: [...periods, score - periods.reduce((a, b) => a + b, 0)], counts };
  };
  const players = [home, away].flatMap((teamId) =>
    roster(teamId).map((p, i) => ({
      id: p.id, name: p.name, teamId, minutes: around(34 - i * 2, 4),
      numbers: {
        points: around(26 - i * 3, 7), rebounds: around(i === 2 ? 11 : 5, 4), assists: around(i === 1 ? 8 : 3, 3), three_pointers_made: around(i === 3 ? 3 : 1, 2),
        steals: around(1, 1), blocks: around(i === 2 ? 3 : 0, 2), free_throws_made: around(6 - i, 3),
      },
    }))
  );
  return { id, startTime: `${day}T23:00:00.000Z`, home: team(home, homePoints), away: team(away, awayPoints), players };
}

/** Twelve games per team from 2026-12-01 on, oldest first */
export function league(): FinishedGame[] {
  seed = 1;
  const games: FinishedGame[] = [];
  for (let round = 0; round < 12; round++) {
    const order = TEAMS.map((_, i) => TEAMS[(i * (round % 2 ? 5 : 1) + round) % 6]);
    for (let i = 0; i < 6; i += 2) {
      const homePoints = around(114, 12);
      const awayPoints = around(112, 12);
      games.push(game(`g${round}-${i}`, addDays('2026-12-01', round * 2), order[i], order[i + 1], homePoints, awayPoints === homePoints ? awayPoints + 1 : awayPoints));
    }
  }
  return games;
}

export function roster(teamId: string): RosterPlayer[] {
  return Array.from({ length: PLAYERS_PER_TEAM }, (_, i) => ({ id: `${teamId}-${i}`, name: `Player ${teamId}${i}`, available: true }));
}
