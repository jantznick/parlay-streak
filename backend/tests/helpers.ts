import { readFileSync } from 'fs';
import { join } from 'path';
import type { TimePeriod } from '@shared/types/bets';

export type FixtureName = 'final' | 'final-overtime' | 'postponed' | 'scheduled';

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
