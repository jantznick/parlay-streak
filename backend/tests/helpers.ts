import { readFileSync } from 'fs';
import { join } from 'path';

export type FixtureName = 'final' | 'final-overtime' | 'postponed' | 'scheduled';

/** A real ESPN game summary, cut down to the parts settling reads. A fresh copy each time. */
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

const teamPoints = (id: string) => ({
  subject_type: 'TEAM' as const,
  subject_id: id,
  subject_name: id,
  metric: 'points',
  time_period: 'FULL_GAME' as const,
});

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
