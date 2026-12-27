/**
 * ESPN's public pages as the data source. Its terms allow personal use only, so this is for building
 * and testing at home; a business needs another source.
 */
import { flattenDrives } from '@shared/config/sports/football';
import type { SportConfig } from '@shared/types/sports';
import { ApiSportsService } from '../apiSports.service';
import { configKey, getSportConfig } from '../betResolution.service';
import { mapEspnStatus } from '../espnStatus';
import type { FinishedGame, RecentTeam, RosterPlayer, SportsDataSource } from './types';

interface RecentNumbers {
  /** Which of a player's numbers to keep. A game where one of them does not add up is not used. */
  players: string[];
  teams: string[];
  /** Players who cannot be picked for: it is not known ahead which goalie plays */
  skipTable?: string;
  /** How well known a player is, when the numbers above do not say */
  fame?: (stats: Record<string, string>) => number;
}

const COLLEGE: RecentNumbers = {
  players: ['points', 'rebounds', 'assists', 'three_pointers_made', 'steals', 'blocks', 'free_throws_made'],
  // With the points: the men's halves are not in the list of periods
  teams: ['points', 'assists', 'three_pointers_made', 'steals', 'blocks', 'free_throws_made'],
};

const RECENT: Record<string, RecentNumbers> = {
  basketball: {
    players: ['points', 'rebounds', 'assists', 'three_pointers_made', 'steals', 'blocks', 'free_throws_made'],
    teams: ['rebounds', 'assists', 'three_pointers_made', 'steals', 'blocks', 'turnovers', 'free_throws_made'],
  },
  'mens-college-basketball': COLLEGE,
  'womens-college-basketball': COLLEGE,
  hockey: {
    players: ['shots', 'hits', 'blocked_shots', 'takeaways', 'faceoffs_won'],
    teams: ['shots', 'hits', 'blocked_shots', 'takeaways', 'faceoffs_won', 'saves'],
    skipTable: 'goalies',
    fame: (stats) => Number(stats.goals) + Number(stats.assists),
  },
  football: {
    players: ['passing_yards', 'completions', 'rushing_yards', 'carries', 'receptions', 'receiving_yards', 'tackles', 'kicking_points', 'punts'],
    teams: ['completions', 'carries', 'first_downs', 'punts'],
    // Quarterbacks, runners and catchers: about 20 for a star
    fame: (stats) => Number(stats['passing.passingYards'] ?? 0) / 13 + (Number(stats['rushing.rushingYards'] ?? 0) + Number(stats['receiving.receivingYards'] ?? 0)) / 5,
  },
};

/** Counted the same way as settling does it */
function teamCounts(data: any, teamId: string, metrics: string[], { box, time_periods }: SportConfig): RecentTeam['counts'] {
  const counts: RecentTeam['counts'] = {};
  for (const metric of metrics) {
    if (!box.addsUp(data, metric)) continue;
    const values = time_periods.map(({ value }) => [value, box.getStat(metric)(data, teamId, 'TEAM', value)] as const);
    counts[metric] = Object.fromEntries(values.filter(([, value]) => value !== null));
  }
  return counts;
}

export class EspnSource extends ApiSportsService implements SportsDataSource {
  async getGameData(sport: string, league: string, gameId: string): Promise<any> {
    return flattenDrives(await super.getGameData(sport, league, gameId));
  }

  async getFinishedGame(sport: string, league: string, gameId: string): Promise<FinishedGame | null> {
    return toFinishedGame(await this.getGameData(sport, league, gameId), sport, league);
  }

  async getRosterPlayers(sport: string, league: string, teamId: string): Promise<RosterPlayer[]> {
    // Not the stored copy: injuries change by the hour
    return toRosterPlayers(await this.getTeamRoster(sport, league, teamId, false));
  }
}

export function toFinishedGame(data: any, sport = 'basketball', league?: string): FinishedGame | null {
  const key = configKey(sport, league).toLowerCase();
  const config = getSportConfig(key);
  const wanted = RECENT[key];
  const id = String(data?.header?.id ?? '');
  const competition = data?.header?.competitions?.find((c: any) => String(c.id) === id);
  if (!id || mapEspnStatus(competition?.status?.type) !== 'completed') return null;
  if (!wanted.players.every((metric) => config.box.addsUp(data, metric))) return null;

  const team = (side: 'home' | 'away'): RecentTeam | null => {
    const found = competition.competitors?.find((c: any) => c.homeAway === side);
    const periods = (found?.linescores || []).map((line: any) => Number(line.displayValue));
    const score = Number(found?.score);
    const total = periods.reduce((sum: number, value: number) => sum + value, 0);
    if (periods.length < config.minPeriods || total !== score || (score === 0 && !config.canEndWithoutScore)) return null;
    return { id: String(found.team.id), score, periods, counts: teamCounts(data, String(found.team.id), wanted.teams, config) };
  };
  const home = team('home');
  const away = team('away');
  if (!home || !away) return null;

  const players = config.box.players(data)
    .filter((p) => (p.minutes ?? 0) > 0 && p.group !== wanted.skipTable)
    .map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      minutes: Math.round(p.minutes!),
      numbers: {
        ...Object.fromEntries(wanted.players.map((metric) => [metric, config.box.getStat(metric)(data, p.id, 'PLAYER') ?? 0])),
        ...(wanted.fame ? { fame: wanted.fame(p.stats) } : {}),
      },
    }));
  return { id, startTime: new Date(competition.date).toISOString(), home, away, players };
}

export function toRosterPlayers(roster: any): RosterPlayer[] {
  // Basketball lists the players, hockey groups of players
  const athletes = roster?.athletes?.flatMap?.((entry: any) => entry.items ?? [entry]);
  if (!Array.isArray(athletes) || athletes.length === 0) throw new Error('The roster is empty');
  return athletes.map((athlete: any) => ({
    id: String(athlete.id),
    name: athlete.displayName,
    available: athlete.status?.type === 'active' && (athlete.injuries || []).length === 0,
  }));
}
