/**
 * Makes the bets for the coming days and keeps them right as injuries and schedules change. What a good bet
 * is, is decided in betRules.ts.
 *
 * A bet somebody has picked never changes. A bet nobody has picked is replaced when its numbers change; the new
 * one gets a new id, so nobody can pick a line they did not see.
 */
import { Prisma, type Game, type PrismaClient } from '@prisma/client';
import type { DailyBetsRunSummary } from '@shared/types';
import { isScoreAgainstScore } from '@shared/utils/betSides';
import { logger } from '../../utils/logger';
import { saveGame } from '../gameStore';
import type { FinishedGame, RosterPlayer, SportsDataSource } from '../sportsData';
import { BETS_PER_GAME, makeBets, playersIn, RecentForm, type BetDraft, type LeagueRules, type TeamInfo } from './betRules';
import { MENS_COLLEGE, WOMENS_COLLEGE } from './college';
import { addDays, daysBetween, easternDay, easternHour } from './easternDay';
import { NBA } from './nba';
import { NFL } from './nfl';
import { NHL } from './nhl';

/** One after the other. A league that fails does not stop the next. */
export const LEAGUES: LeagueRules[] = [NBA, NHL, NFL, MENS_COLLEGE, WOMENS_COLLEGE];

export const DAYS_AHEAD = 7;
/** Results are kept this much longer than they are used */
const KEEP_EXTRA_DAYS = 20;
/** Between two requests to the data source */
const REQUEST_GAP_MS = 1000;
/** A run starts at the first check after each of these hours, US Eastern: in the morning, and before most games */
const RUN_HOURS = [6, 15];
/** A run that never finished (the app stopped) no longer counts as running after this long */
const STALE_RUN_MS = 30 * 60 * 1000;

const OFF_SCHEDULE = 'The game is no longer on the schedule.';

export interface RunOptions {
  leagues?: LeagueRules[];
  now?: Date;
  requestGapMs?: number;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One full run. Returns what it did; problems with single games are counted, not thrown. */
export async function makeDailyBets(
  prisma: PrismaClient,
  source: SportsDataSource,
  { now = new Date(), requestGapMs = REQUEST_GAP_MS, leagues = LEAGUES }: RunOptions = {}
): Promise<DailyBetsRunSummary> {
  const run = await prisma.dailyBetsRun.create({ data: { startedAt: now } });
  const summary: DailyBetsRunSummary = { games: 0, made: 0, replaced: 0, kept: 0, closed: 0, problems: [] };
  /** One request at a time, with a pause after each */
  const ask = async <T>(request: () => Promise<T>): Promise<T> => {
    try {
      return await request();
    } finally {
      await wait(requestGapMs);
    }
  };

  await removeScoreAgainstScore(prisma, now);

  let failure: unknown;
  for (const rules of leagues) {
    try {
      await makeLeagueBets(prisma, source, rules, now, ask, summary);
    } catch (error: any) {
      logger.error(`Daily bets for the ${rules.name} failed: ${error.message}`);
      summary.problems.push(`${rules.name}: ${error.message}`);
      failure ??= error;
    }
  }
  // With no schedule at all nothing was done, so the next check tries again
  await finishRun(prisma, run.id, !failure && !summary.problems.some((problem) => problem.includes('Schedule for')), summary);
  if (failure) throw failure;
  return summary;
}

type Ask = <T>(request: () => Promise<T>) => Promise<T>;

async function makeLeagueBets(
  prisma: PrismaClient, source: SportsDataSource, rules: LeagueRules, now: Date, ask: Ask, summary: DailyBetsRunSummary
): Promise<void> {
  const { sport, league, name } = rules;
  const today = easternDay(now);
  const through = await readRecentResults(prisma, source, rules, today, ask, summary);
  summary.resultsThrough = { ...summary.resultsThrough, [league]: through };
  const recent = await prisma.recentGame.findMany({ where: { league, startTime: { gte: new Date(`${addDays(today, -rules.daysBack)}T00:00:00Z`) } } });
  const form = new RecentForm(recent.map((row) => row.data as unknown as FinishedGame), rules);

  const games: Game[] = [];
  const daysRead: string[] = [];
  for (const day of daysBetween(today, addDays(today, DAYS_AHEAD - 1))) {
    try {
      for (const game of await ask(() => source.getGames(sport, league, day))) games.push(await saveGame(prisma, game));
      daysRead.push(day);
    } catch (error: any) {
      summary.problems.push(`${name}: Schedule for ${day}: ${error.message}`);
    }
  }

  const rosters = new Map<string, RosterPlayer[] | null>();
  const rosterOf = async (teamId: string) => {
    if (!rosters.has(teamId)) {
      rosters.set(
        teamId,
        await ask(() => source.getRosterPlayers(sport, league, teamId)).catch((error: any) => {
          summary.problems.push(`${name}: Roster of team ${teamId}: ${error.message}`);
          return null;
        })
      );
    }
    return rosters.get(teamId)!;
  };

  for (const game of games) {
    if (game.status === 'postponed' || game.status === 'canceled') {
      summary.closed += await closeBets(prisma, game.id, `Game ${game.status}.`);
      continue;
    }
    if (game.status !== 'scheduled' || game.startTime <= now) continue;
    // A game that already has picks keeps them up to date, also when a team drops out of the ranking
    if (rules.isWanted && !rules.isWanted({ rankedTeams: rankedTeamsIn(game) }) && (await prisma.bet.count({ where: { gameId: game.id, autoKey: { not: null } } })) === 0) continue;
    try {
      const teams = teamsOf(game, rules);
      // No points in asking for the rosters of an exhibition team
      if (!form.knows(teams.home.id) || !form.knows(teams.away.id)) continue;
      const home = await rosterOf(teams.home.id);
      const away = await rosterOf(teams.away.id);
      // Without both rosters it is not known who is hurt, so the bets stay as they are
      if (!home || !away) continue;
      const drafts = makeBets({ externalId: game.externalId!, ...teams, rosters: { home, away } }, form);
      await updateGameBets(prisma, game, drafts, unavailablePlayers(home, away), summary);
      summary.games++;
    } catch (error: any) {
      logger.error(`Daily bets for game ${game.id} failed: ${error.message}`);
      summary.problems.push(`${game.awayTeam} @ ${game.homeTeam}: ${error.message}`);
    }
  }

  await prisma.recentGame.deleteMany({ where: { league, startTime: { lt: new Date(`${addDays(today, -rules.daysBack - KEEP_EXTRA_DAYS)}T00:00:00Z`) } } });
  summary.closed += await closeMissingGames(prisma, league, new Set(games.map((game) => game.id)), daysRead, now);
}

/** Open automatic bets of coming games that pit the two scores against each other and that nobody picked */
async function findScoreAgainstScore(prisma: Prisma.TransactionClient, now: Date): Promise<string[]> {
  const open = await prisma.bet.findMany({
    where: { source: 'auto', betType: 'COMPARISON', outcome: 'pending', selections: { none: {} }, game: { startTime: { gt: now } } },
    select: { id: true, config: true },
  });
  return open.filter((bet) => isScoreAgainstScore(bet.config)).map((bet) => bet.id);
}

/** An older version made these. The run that follows fills their places; a picked one stays and settles as usual. */
async function removeScoreAgainstScore(prisma: PrismaClient, now: Date): Promise<void> {
  const removed = await prisma.$transaction(async (tx) => {
    const found = await findScoreAgainstScore(tx, now);
    if (found.length === 0) return 0;
    // From here on nobody can pick them, so look once more who did
    await tx.$queryRaw`SELECT id FROM bets WHERE id IN (${Prisma.join(found)}) FOR UPDATE`;
    return (await tx.bet.deleteMany({ where: { id: { in: found }, selections: { none: {} } } })).count;
  });
  if (removed > 0) logger.info(`Daily bets: removed ${removed} of one score against the other`);
}

async function finishRun(prisma: PrismaClient, id: string, ok: boolean, summary: DailyBetsRunSummary) {
  await prisma.dailyBetsRun.update({
    where: { id },
    data: { finishedAt: new Date(), ok, summary: summary as unknown as Prisma.InputJsonValue },
  });
}

/**
 * Read the finished games that are not saved yet. Returns the last day up to which every game is saved, so the
 * next run starts there.
 */
async function readRecentResults(
  prisma: PrismaClient,
  source: SportsDataSource,
  { sport, league, name, daysBack }: LeagueRules,
  today: string,
  ask: Ask,
  summary: DailyBetsRunSummary
): Promise<string> {
  const oldest = addDays(today, -daysBack);
  const last = await prisma.dailyBetsRun.findFirst({ where: { ok: true }, orderBy: { startedAt: 'desc' } });
  const through = (last?.summary as unknown as DailyBetsRunSummary | null)?.resultsThrough?.[league];
  // Results saved by an older version lack some numbers, and are read again once
  const saved = await prisma.recentGame.findMany({ where: { league, startTime: { gte: new Date(`${oldest}T00:00:00Z`) } } });
  const upToDate = new Set(saved.filter((row) => hasAllNumbers(row.data)).map((row) => row.externalId));
  const first = through && through >= oldest && upToDate.size === saved.length ? addDays(through, 1) : oldest;

  let complete = addDays(first, -1);
  let gap = false;
  for (const day of daysBetween(first, addDays(today, -1))) {
    try {
      for (const game of await ask(() => source.getGames(sport, league, day))) {
        if (game.status === 'postponed' || game.status === 'canceled') continue;
        if (game.status !== 'completed') {
          gap = true; // Still being played, just after midnight
          continue;
        }
        if (upToDate.has(game.externalId)) continue;
        const finished = await ask(() => source.getFinishedGame(sport, league, game.externalId));
        if (!finished) {
          // The numbers do not add up. One game less in the averages does no harm.
          logger.warn(`Daily bets: game ${game.externalId} has no usable numbers and is left out`);
          await prisma.recentGame.deleteMany({ where: { externalId: game.externalId } });
          continue;
        }
        const row = { league, startTime: new Date(finished.startTime), data: finished as unknown as Prisma.InputJsonValue };
        await prisma.recentGame.upsert({ where: { externalId: finished.id }, create: { externalId: finished.id, ...row }, update: row });
      }
    } catch (error: any) {
      gap = true;
      summary.problems.push(`${name}: Results of ${day}: ${error.message}`);
    }
    if (!gap) complete = day;
  }
  return complete;
}

function hasAllNumbers(data: unknown): boolean {
  const game = data as Partial<FinishedGame>;
  return game.home?.score !== undefined && !!game.home.counts && !!game.away?.counts;
}

function teamsOf(game: Game, { bySchool }: LeagueRules): { home: TeamInfo; away: TeamInfo } {
  const teams = (game.metadata as any).apiData.teams;
  const info = (team: any): TeamInfo =>
    bySchool
      ? { id: String(team.id), name: team.displayName, short: team.school || team.displayName, isPlace: true }
      : { id: String(team.id), name: team.displayName, short: team.name };
  return { home: info(teams.home), away: info(teams.away) };
}

function rankedTeamsIn(game: Game): number {
  const teams = (game.metadata as any).apiData.teams;
  return [teams.home, teams.away].filter((team) => team.rank).length;
}

function unavailablePlayers(home: RosterPlayer[], away: RosterPlayer[]): (id: string) => boolean {
  const available = new Set([...home, ...away].filter((player) => player.available).map((player) => player.id));
  return (id) => !available.has(id);
}

/** Bring one game's daily bets in line with the new drafts. */
async function updateGameBets(
  prisma: PrismaClient,
  game: Game,
  drafts: BetDraft[],
  isUnavailable: (playerId: string) => boolean,
  summary: DailyBetsRunSummary
): Promise<void> {
  const counts = await prisma.$transaction(async (tx) => {
    // Nobody can add a pick to these bets until this is done, so a picked bet is never taken away
    await tx.$queryRaw`SELECT id FROM bets WHERE game_id = ${game.id} FOR UPDATE`;
    const existing = await tx.bet.findMany({ where: { gameId: game.id }, include: { _count: { select: { selections: true } } } });
    const { removedAutoBets } = await tx.game.findUniqueOrThrow({ where: { id: game.id }, select: { removedAutoBets: true } });

    // Edited bets belong to the admin, picked bets to the players
    const fixed = existing.filter((bet) => bet.source !== 'auto' || bet._count.selections > 0);
    const loose = existing.filter((bet) => !fixed.includes(bet));

    const takenKeys = new Set([...fixed.map((bet) => bet.autoKey), ...removedAutoBets]);
    const takenPlayers = new Set(fixed.flatMap((bet) => playersIn(bet.config)));
    const takenTexts = new Set(fixed.map((bet) => describe(bet)));
    const room = BETS_PER_GAME - fixed.filter((bet) => bet.autoKey).length - removedAutoBets.length;
    const wanted = drafts
      .filter((d) => !takenKeys.has(d.autoKey) && !takenTexts.has(describe(d)) && !playersIn(d.config).some((id) => takenPlayers.has(id)))
      .slice(0, Math.max(0, room));

    const unchanged = loose.filter((bet) => wanted.some((d) => d.autoKey === bet.autoKey && sameConfig(d.config, bet.config)));
    const outdated = loose.filter((bet) => !unchanged.includes(bet));
    await tx.bet.deleteMany({ where: { id: { in: outdated.map((bet) => bet.id) } } });

    // The hint tells about the latest games, also when the line stays
    for (const bet of unchanged) {
      const { hint, level, displayText } = wanted.find((d) => d.autoKey === bet.autoKey)!;
      await tx.bet.update({ where: { id: bet.id }, data: { hint, level, displayText, description: displayText, closedReason: null } });
    }

    const missing = wanted.filter((d) => !unchanged.some((bet) => bet.autoKey === d.autoKey));
    const remaining = existing.filter((bet) => !outdated.includes(bet));
    let priority = Math.max(0, ...remaining.map((bet) => bet.priority));
    for (const { autoKey, betType, config, displayText, hint, level } of missing) {
      // A new line takes the old one's place in the list
      const place = outdated.find((bet) => bet.autoKey === autoKey)?.priority;
      await tx.bet.create({
        data: {
          gameId: game.id, source: 'auto', autoKey, betType, config: config as unknown as Prisma.InputJsonValue,
          displayText, description: displayText, hint, level, priority: place ?? ++priority,
        },
      });
      if (place) priority = Math.max(priority, place);
    }
    if (missing.length > 0 || outdated.length > 0) {
      // Close the gaps, in the order they are in now
      const ordered = await tx.bet.findMany({ where: { gameId: game.id }, orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }], select: { id: true } });
      for (const [i, { id }] of ordered.entries()) await tx.bet.update({ where: { id }, data: { priority: i + 1 } });
    }

    let closed = 0;
    for (const bet of fixed) {
      if (!bet.autoKey || bet.outcome !== 'pending') continue;
      const out = playersIn(bet.config).filter(isUnavailable);
      const reason = out.length > 0 ? `${playerName(bet.config, out[0])} may not play.` : null;
      if (reason === bet.closedReason) continue;
      await tx.bet.update({ where: { id: bet.id }, data: { closedReason: reason } });
      if (reason) closed++;
    }
    const replaced = missing.filter((d) => outdated.some((bet) => bet.autoKey === d.autoKey)).length;
    return { made: missing.length - replaced, replaced, kept: unchanged.length + fixed.length, closed };
  });

  summary.made += counts.made;
  summary.replaced += counts.replaced;
  summary.kept += counts.kept;
  summary.closed += counts.closed;
}

/** What a bet is about, without its line: two bets with the same description are duplicates. */
function describe(bet: { betType: string; config: any }): string {
  const parts = [bet.config?.participant, bet.config?.participant_1, bet.config?.participant_2]
    .filter(Boolean)
    .map((p) => [p.subject_type, p.subject_id, p.metric, p.time_period].join('|'));
  return [bet.betType, ...parts.sort()].join(' ');
}

/** jsonb keeps the values, not the order of the keys */
function sameConfig(a: unknown, b: unknown): boolean {
  const sorted = (value: any): any =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
      : value;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

function playerName(config: any, id: string): string {
  return [config.participant, config.participant_1, config.participant_2].find((p) => p?.subject_id === id)?.subject_name ?? 'The player';
}

/** Take no new picks on a game's daily bets. Unpicked ones stay too: the game may be back on tomorrow. */
async function closeBets(prisma: PrismaClient, gameId: string, reason: string): Promise<number> {
  const { count } = await prisma.bet.updateMany({
    where: { gameId, autoKey: { not: null }, outcome: 'pending', closedReason: null },
    data: { closedReason: reason },
  });
  return count;
}

/** Games we saved for a day that the schedule of that day no longer lists */
async function closeMissingGames(prisma: PrismaClient, league: string, listed: Set<string>, daysRead: string[], now: Date): Promise<number> {
  const saved = await prisma.game.findMany({
    where: { startTime: { gt: now }, status: 'scheduled', bets: { some: { autoKey: { not: null }, outcome: 'pending' } } },
    select: { id: true, startTime: true, metadata: true },
  });
  let closed = 0;
  for (const game of saved) {
    if ((game.metadata as any)?.league?.id !== league || listed.has(game.id) || !daysRead.includes(easternDay(game.startTime))) continue;
    closed += await closeBets(prisma, game.id, OFF_SCHEDULE);
  }
  return closed;
}

/** When the latest planned run should have started */
export function lastPlannedRun(now: Date): { day: string; hour: number } {
  const day = easternDay(now);
  const hour = [...RUN_HOURS].reverse().find((h) => h <= easternHour(now));
  return hour === undefined ? { day: addDays(day, -1), hour: RUN_HOURS[RUN_HOURS.length - 1] } : { day, hour };
}

export async function isRunDue(prisma: PrismaClient, now: Date): Promise<boolean> {
  const last = await prisma.dailyBetsRun.findFirst({ where: { ok: true }, orderBy: { startedAt: 'desc' } });
  if (!last || (await findScoreAgainstScore(prisma, now)).length > 0) return true;
  const planned = lastPlannedRun(now);
  const lastDay = easternDay(last.startedAt);
  return lastDay < planned.day || (lastDay === planned.day && easternHour(last.startedAt) < planned.hour);
}

export async function isRunning(prisma: PrismaClient, now: Date = new Date()): Promise<boolean> {
  const open = await prisma.dailyBetsRun.count({
    where: { finishedAt: null, startedAt: { gt: new Date(now.getTime() - STALE_RUN_MS) } },
  });
  return open > 0;
}

/** Starts a run if none is going on. Says at once whether it did; the run itself takes minutes. */
export async function startRun(prisma: PrismaClient, source: SportsDataSource): Promise<boolean> {
  if (await isRunning(prisma)) return false;
  makeDailyBets(prisma, source)
    .then((summary) => logger.info(`Daily bets: ${JSON.stringify(summary)}`))
    .catch((error: any) => logger.error(`Daily bets failed: ${error.message}`));
  return true;
}

/** Check now and then every `intervalMs` whether a run is due. Returns a function that stops it. */
export function startDailyBets(prisma: PrismaClient, source: SportsDataSource, intervalMs: number): () => void {
  const check = async () => {
    try {
      if (await isRunDue(prisma, new Date())) await startRun(prisma, source);
    } catch (error: any) {
      logger.error(`Checking whether daily bets are due failed: ${error.message}`);
    }
  };
  void check();
  const timer = setInterval(check, intervalMs);
  return () => clearInterval(timer);
}

