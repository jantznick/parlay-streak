/**
 * ESPN's public pages as the data source. Its terms allow personal use only, so this is for building
 * and testing at home; a business needs another source.
 */
import { BASKETBALL_CONFIG, boxScoreAddsUp, getBoxScorePlayers } from '@shared/config/sports/basketball';
import { ApiSportsService } from '../apiSports.service';
import { mapEspnStatus } from '../espnStatus';
import type { FinishedGame, RecentTeam, RosterPlayer, SportsDataSource } from './types';

const THREES = 'threePointFieldGoalsMade-threePointFieldGoalsAttempted';
const FREE_THROWS = 'freeThrowsMade-freeThrowsAttempted';
const PLAYER_METRICS = ['points', 'rebounds', 'assists', 'three_pointers_made', 'steals', 'blocks', 'free_throws_made'];
const TEAM_METRICS = ['rebounds', 'assists', 'three_pointers_made', 'steals', 'blocks', 'turnovers', 'free_throws_made'];
const PERIODS = ['FULL_GAME', 'Q1', 'Q2', 'Q3', 'Q4', 'H1'] as const;

/** Counted the same way as settling does it */
function teamCounts(data: any, teamId: string): RecentTeam['counts'] {
  const counts: RecentTeam['counts'] = {};
  for (const metric of TEAM_METRICS) {
    const read = BASKETBALL_CONFIG.metrics.find((m) => m.value === metric)?.endGameStatFetchKey;
    if (typeof read !== 'function' || !boxScoreAddsUp(data, metric)) continue;
    const values = PERIODS.map((period) => [period, read(data, teamId, 'TEAM', period)] as const);
    counts[metric] = Object.fromEntries(values.filter(([, value]) => value !== null));
  }
  return counts;
}

export class EspnSource extends ApiSportsService implements SportsDataSource {
  async getFinishedGame(sport: string, league: string, gameId: string): Promise<FinishedGame | null> {
    return toFinishedGame(await this.getGameData(sport, league, gameId));
  }

  async getRosterPlayers(sport: string, league: string, teamId: string): Promise<RosterPlayer[]> {
    // Not the stored copy: injuries change by the hour
    return toRosterPlayers(await this.getTeamRoster(sport, league, teamId, false));
  }
}

export function toFinishedGame(data: any): FinishedGame | null {
  const id = String(data?.header?.id ?? '');
  const competition = data?.header?.competitions?.find((c: any) => String(c.id) === id);
  if (!id || mapEspnStatus(competition?.status?.type) !== 'completed') return null;
  if (!PLAYER_METRICS.every((metric) => boxScoreAddsUp(data, metric))) return null;

  const team = (side: 'home' | 'away'): RecentTeam | null => {
    const found = competition.competitors?.find((c: any) => c.homeAway === side);
    const quarters = (found?.linescores || []).map((line: any) => Number(line.displayValue));
    const points = Number(found?.score);
    const total = quarters.reduce((sum: number, value: number) => sum + value, 0);
    return quarters.length >= 4 && points > 0 && total === points ? { id: String(found.team.id), points, quarters, counts: teamCounts(data, String(found.team.id)) } : null;
  };
  const home = team('home');
  const away = team('away');
  if (!home || !away) return null;

  const names = new Map<string, string>(
    (data.boxscore?.players || []).flatMap((group: any) =>
      (group.statistics?.[0]?.athletes || []).map((line: any) => [String(line.athlete?.id), line.athlete?.displayName])
    )
  );
  const players = getBoxScorePlayers(data)
    .filter((p) => Number(p.stats.minutes) > 0)
    .map((p) => ({
      id: p.id,
      name: names.get(p.id) || '',
      teamId: p.teamId,
      minutes: Number(p.stats.minutes),
      points: Number(p.stats.points),
      rebounds: Number(p.stats.rebounds),
      assists: Number(p.stats.assists),
      threes: Number(p.stats[THREES].split('-')[0]),
      steals: Number(p.stats.steals),
      blocks: Number(p.stats.blocks),
      freeThrows: Number(p.stats[FREE_THROWS].split('-')[0]),
    }));
  return { id, startTime: new Date(competition.date).toISOString(), home, away, players };
}

export function toRosterPlayers(roster: any): RosterPlayer[] {
  const athletes = roster?.athletes;
  if (!Array.isArray(athletes) || athletes.length === 0) throw new Error('The roster is empty');
  return athletes.map((athlete: any) => ({
    id: String(athlete.id),
    name: athlete.displayName,
    available: athlete.status?.type === 'active' && (athlete.injuries || []).length === 0,
  }));
}
