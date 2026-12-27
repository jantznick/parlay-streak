import { readFileSync } from 'fs';
import { join } from 'path';
import { METRIC_SOURCES } from '@shared/config/sports/basketball';
import type { TimePeriod } from '@shared/types/bets';

export type FixtureName = 'final' | 'final-overtime' | 'postponed' | 'scheduled' | 'nhl-shootout' | 'nfl-tie' | 'mens-college-overtime' | 'womens-college';

/**
 * A real ESPN game summary, cut down to the parts settling reads. A fresh copy each time.
 * Only final-overtime has the box score and the play-by-play.
 */
export function fixture(name: FixtureName): any {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf-8'));
}

export function competitor(data: any, side: 'home' | 'away'): any {
  return data.header.competitions[0].competitors.find((c: any) => c.homeAway === side);
}

export function setStatus(data: any, name: string, state: string, completed: boolean): any {
  data.header.competitions[0].status = { type: { name, state, completed, description: name } };
  return data;
}

/** The saved game that goes with a summary, in the shape the admin page stores it. */
export function gameFor(data: any) {
  const home = competitor(data, 'home').team;
  const away = competitor(data, 'away').team;
  return {
    externalId: String(data.header.id),
    sport: 'BASKETBALL',
    homeTeam: home.displayName,
    awayTeam: away.displayName,
    startTime: new Date(data.header.competitions[0].date),
    metadata: { league: { id: 'nba' }, apiData: { teams: { home: { id: home.id }, away: { id: away.id } } } },
  };
}

export const participant = (
  subject_type: 'TEAM' | 'PLAYER',
  subject_id: string,
  metric = 'points',
  time_period: TimePeriod = 'FULL_GAME'
) => ({ subject_type, subject_id, subject_name: subject_id, metric, time_period });

const teamPoints = (id: string) => participant('TEAM', id);

export const line = (who: ReturnType<typeof participant>, threshold: number) => ({
  type: 'THRESHOLD' as const,
  participant: who,
  operator: 'OVER' as const,
  threshold,
});

export const versus = (
  participant_1: ReturnType<typeof participant>,
  participant_2: ReturnType<typeof participant>,
  spread?: { direction: '+' | '-'; value: number }
) => ({ type: 'COMPARISON' as const, participant_1, participant_2, operator: 'GREATER_THAN' as const, ...(spread ? { spread } : {}) });

/** A player's line in the box score. */
export function boxScoreLine(data: any, playerId: string): any {
  return data.boxscore.players
    .flatMap((team: any) => team.statistics[0].athletes)
    .find((line: any) => line.athlete.id === playerId);
}

/** Participant 1 is the home team, as the admin page's Quick Moneyline makes it. */
export function winnerBet(data: any) {
  return {
    type: 'COMPARISON' as const,
    participant_1: teamPoints(competitor(data, 'home').team.id),
    participant_2: teamPoints(competitor(data, 'away').team.id),
    operator: 'GREATER_THAN' as const,
  };
}

export function overUnderBet(data: any, side: 'home' | 'away', threshold: number) {
  return {
    type: 'THRESHOLD' as const,
    participant: teamPoints(competitor(data, side).team.id),
    operator: 'OVER' as const,
    threshold,
  };
}

export function hoursAfterStart(data: any, hours: number): Date {
  return new Date(new Date(data.header.competitions[0].date).getTime() + hours * 60 * 60 * 1000);
}

/**
 * What the summary looked like while the game was still going on: everything after `last` (an index in
 * data.plays) is taken off, and the scores and the box score are counted again from the plays that are left.
 */
export function duringGame(finished: any, last: number): any {
  const data = JSON.parse(JSON.stringify(finished));
  data.plays = data.plays.slice(0, last + 1);
  const now = data.plays[last];
  data.meta.lastPlayWallClock = now.wallclock;
  setStatus(data, 'STATUS_IN_PROGRESS', 'in', false);

  const seen = new Set<string>();
  const totals = new Map<string, number>(); // "player|metric"
  for (const play of data.plays) {
    for (const p of play.participants || []) seen.add(String(p.athlete?.id));
    for (const [metric, source] of Object.entries(METRIC_SOURCES)) {
      const found = source.count(play);
      const key = found && `${play.participants?.[found.participant]?.athlete?.id}|${metric}`;
      if (key) totals.set(key, (totals.get(key) ?? 0) + found.amount);
    }
  }
  const rewrite = (value: string, part: number | undefined, n: number) =>
    part === undefined ? String(n) : value.split('-').map((v, i) => (i === part ? String(n) : v)).join('-');
  const teamTotals = new Map<string, number>();
  for (const group of data.boxscore.players) {
    const table = group.statistics[0];
    for (const player of table.athletes) {
      if (player.didNotPlay || !player.stats?.length) continue;
      const id = String(player.athlete.id);
      player.stats[table.keys.indexOf('minutes')] = seen.has(id) ? '5' : '0';
      for (const [metric, source] of Object.entries(METRIC_SOURCES)) {
        const n = totals.get(`${id}|${metric}`) ?? 0;
        const at = table.keys.indexOf(source.playerKey);
        player.stats[at] = rewrite(player.stats[at], source.part, n);
        const key = `${group.team.id}|${metric}`;
        teamTotals.set(key, (teamTotals.get(key) ?? 0) + n);
      }
    }
  }
  for (const team of data.boxscore.teams) {
    for (const [metric, source] of Object.entries(METRIC_SOURCES)) {
      const stat = team.statistics.find((s: any) => s.name === source.teamKey);
      if (stat) stat.displayValue = rewrite(stat.displayValue, source.part, teamTotals.get(`${team.team.id}|${metric}`) ?? 0);
    }
  }
  for (const side of ['home', 'away'] as const) {
    const team = competitor(data, side);
    const scores = [...Array(now.period.number)].map((_, i) => {
      const played = data.plays.filter((p: any) => p.period.number <= i + 1);
      return played.at(-1)[`${side}Score`];
    });
    team.score = String(scores.at(-1));
    team.linescores = scores.map((score, i) => ({ displayValue: String(score - (scores[i - 1] ?? 0)) }));
    delete team.winner;
  }
  return data;
}

/** Where a period's "End Period" play is in the plays. */
export const endOfPeriod = (data: any, period: number): number =>
  data.plays.findIndex((p: any) => p.type?.id === '412' && p.period.number === period);
