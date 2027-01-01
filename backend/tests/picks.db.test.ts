/** Making picks, parlays and accounts through the real server, against a throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'crypto';
import type { AddressInfo } from 'net';
import { PrismaClient } from '@prisma/client';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);

const PASSWORD = 'correct-horse-9';
let base = '';
let close = () => {};

/** One signed-in player, with a cookie jar of one */
class Player {
  cookie = '';
  async call(method: string, path: string, body?: object, more: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}), ...more },
      body: body && JSON.stringify(body),
    });
    this.cookie = res.headers.get('set-cookie')?.split(';')[0] ?? this.cookie;
    const { data, error } = (await res.json()) as any;
    return { status: res.status, data, code: error?.code };
  }
}

let player: Player;
const bets: string[] = [];

before(async () => {
  if (!url) return;
  Object.assign(process.env, { DATABASE_URL: url, SESSION_SECRET: 'test', NODE_ENV: 'staging', ADMIN_EMAILS: 'Boss@example.com' });
  const server = (await import('../src/app')).default;
  await new Promise<void>((ready) => server.listen(0, ready));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  close = () => { server.closeAllConnections(); server.close(); };
});

beforeEach(async () => {
  if (!url) return;
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
  const game = await prisma.game.create({
    data: { sport: 'BASKETBALL', homeTeam: 'Home', awayTeam: 'Away', startTime: new Date(Date.now() + 3600_000) },
  });
  bets.length = 0;
  for (let i = 0; i < 5; i++) {
    bets.push((await prisma.bet.create({ data: { gameId: game.id, betType: 'THRESHOLD', displayText: `Q${i}`, config: {} } })).id);
  }
  (await import('../src/middleware/authLimits')).clearCounts();
  player = new Player();
  await player.call('POST', '/api/auth/register', { username: 'tester', email: 'tester@example.com', password: PASSWORD, age: 30 });
  await prisma.user.updateMany({ data: { emailVerified: true } });
});
after(async () => {
  if (!url) return;
  close();
  await prisma.$disconnect();
  setTimeout(() => process.exit(), 200).unref();
});

const select = (i: number, selectedSide = 'over') => player.call('POST', `/api/bets/${bets[i]}/select`, { selectedSide });
const start = async (i: number, selectedSide = 'over') =>
  (await player.call('POST', '/api/parlays/start', { betId: bets[i], selectedSide })).data.parlay;
const add = (parlayId: string, i: number, selectedSide = 'over') =>
  player.call('POST', `/api/parlays/${parlayId}/add-selection`, { betId: bets[i], selectedSide });
const picks = () => prisma.userBetSelection.findMany({ orderBy: { createdAt: 'asc' } });

test('a question can be a single pick only once, on either side', options, async () => {
  assert.equal((await select(0)).status, 200);
  for (const side of ['over', 'under']) assert.equal((await select(0, side)).code, 'ALREADY_PICKED');
  assert.equal((await picks()).length, 1);
});

test('ten requests at the same moment still save one pick', options, async () => {
  const answers = await Promise.all(Array.from({ length: 10 }, () => select(0)));
  assert.equal(answers.filter((a) => a.status === 200).length, 1);
  assert.ok(answers.every((a) => a.status === 200 || a.code === 'ALREADY_PICKED'));
  assert.equal((await picks()).length, 1);
});

test('a question is never twice in one parlay, but may be in two', options, async () => {
  const a = await start(0);
  assert.equal((await add(a.id, 0)).code, 'ALREADY_PICKED');
  assert.equal((await add(a.id, 0, 'under')).code, 'ALREADY_PICKED');
  const added = await Promise.all([add(a.id, 1), add(a.id, 1), add(a.id, 1)]);
  assert.equal(added.filter((x) => x.status === 200).length, 1);
  const b = await start(0, 'under');
  assert.equal((await add(b.id, 1)).status, 200);
  const saved = await prisma.parlay.findUniqueOrThrow({ where: { id: a.id }, include: { selections: true } });
  assert.deepEqual([saved.betCount, saved.parlayValue, saved.selections.length], [2, 2, 2]);
});

test('a saved single moves into a parlay', options, async () => {
  const { data } = await select(0);
  const parlay = await start(1);
  const res = await player.call('POST', `/api/parlays/${parlay.id}/add-selection`, {
    betId: bets[0], selectedSide: 'over', existingSelectionId: data.selection.id,
  });
  assert.equal(res.data.parlay.betCount, 2);
  assert.deepEqual((await picks()).map((p) => p.parlayId), [parlay.id, parlay.id]);
});

test('a parlay left with one pick becomes a single, without doubling one that is there', options, async () => {
  await select(0);
  const parlay = await start(0);
  await player.call('DELETE', `/api/parlays/${parlay.id}`);
  assert.deepEqual((await picks()).map((p) => p.parlayId), [null]);
  const other = await start(1);
  await player.call('DELETE', `/api/parlays/${other.id}`);
  assert.equal((await picks()).filter((p) => p.parlayId === null).length, 2);
});

test('a parlay that never got a second pick is a single pick once its game starts', options, async () => {
  await start(0);
  await prisma.game.updateMany({ data: { startTime: new Date(Date.now() - 1000) } });
  const { ParlayLockingService } = await import('../src/services/parlayLocking.service');
  await ParlayLockingService.checkAndLockParlays();
  assert.equal(await prisma.parlay.count(), 0);
  assert.deepEqual((await picks()).map((p) => p.parlayId), [null]);
});

test('a parlay can be locked by hand, and then nothing about it changes', options, async () => {
  const parlay = await start(0);
  const lock = (id: string) => player.call('POST', `/api/parlays/${id}/lock`);
  assert.equal((await lock(parlay.id)).status, 400); // one pick
  await add(parlay.id, 1);
  assert.ok((await lock(parlay.id)).data.parlay.lockedAt);
  const refused = [
    await lock(parlay.id),
    await add(parlay.id, 2),
    await player.call('PATCH', `/api/parlays/${parlay.id}`, { insured: true }),
    await player.call('DELETE', `/api/parlays/${parlay.id}`),
    await player.call('DELETE', `/api/parlays/${parlay.id}/selections/${parlay.selections[0].id}`),
  ];
  assert.deepEqual(refused.map((r) => r.code), Array(5).fill('PARLAY_LOCKED'));
  assert.deepEqual((await picks()).map((p) => p.status), ['locked', 'locked']);
  assert.notEqual((await new Player().call('POST', `/api/parlays/${parlay.id}/lock`)).status, 200);
});

test('a pick in a parlay is not deleted behind its back', options, async () => {
  const parlay = await start(0);
  assert.equal((await player.call('DELETE', `/api/bets/selections/${parlay.selections[0].id}`)).code, 'IN_PARLAY');
});

test('email addresses work in any case', options, async () => {
  const other = new Player();
  assert.equal((await other.call('POST', '/api/auth/login', { email: 'TESTER@Example.com', password: PASSWORD })).status, 200);
  assert.notEqual((await new Player().call('POST', '/api/auth/register', { username: 'second', email: 'Tester@Example.com', password: PASSWORD, age: 30 })).status, 201);
  await new Player().call('POST', '/api/auth/register', { username: 'boss', email: 'BOSS@example.com', password: PASSWORD, age: 30 });
  const boss = new Player();
  await boss.call('POST', '/api/auth/login', { email: 'boss@Example.com', password: PASSWORD });
  assert.equal((await boss.call('GET', '/api/auth/me')).data.user.isAdmin, true);
});

test('the house login confirms only the address it was used with', options, async () => {
  const token = (email: string) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = `${part({ alg: 'HS256' })}.${part({ iss: 'https://login.test/', aud: 'app', exp: Date.now() / 1000 + 60, email })}`;
    return `${body}.${createHmac('sha256', 'house').update(body).digest('base64url')}`;
  };
  await prisma.user.updateMany({ data: { emailVerified: false } });
  const seen = async (headers: Record<string, string>) => (await player.call('GET', '/api/auth/me', undefined, headers)).data.user.emailVerified;

  assert.equal(await seen({ 'x-authentik-jwt': token('tester@example.com') }), false); // not switched on
  Object.assign(process.env, { HOUSE_LOGIN_ISSUER: 'https://login.test/', HOUSE_LOGIN_AUDIENCE: 'app', HOUSE_LOGIN_SECRET: 'house' });
  assert.equal(await seen({ 'x-authentik-email': 'tester@example.com' }), false);
  assert.equal(await seen({ 'x-authentik-jwt': token('boss@example.com') }), false);
  assert.equal((await select(0)).code, 'EMAIL_NOT_VERIFIED');
  assert.equal(await seen({ 'x-authentik-jwt': token('Tester@example.com') }), true);
  assert.equal((await select(0)).status, 200);
});

test('nobody is signed in as admin without a password', options, async () => {
  const visitor = new Player();
  assert.equal((await visitor.call('POST', '/api/auth/dev-login-admin')).status, 403);
  assert.equal((await visitor.call('GET', '/api/auth/me')).status, 401);
  assert.equal(await prisma.user.count({ where: { email: 'boss@example.com' } }), 0);
});

test("the server refuses one team's score against the other's from the admin, new or by editing", options, async () => {
  process.env.ADMIN_EMAILS = 'boss@example.com';
  const boss = new Player();
  await boss.call('POST', '/api/auth/register', { username: 'boss', email: 'boss@example.com', password: PASSWORD, age: 30 });
  await prisma.user.updateMany({ data: { emailVerified: true } });
  const { gameId } = await prisma.bet.findUniqueOrThrow({ where: { id: bets[0] } });
  const side = (subject_type: string, subject_id: string, metric = 'points', time_period = 'FULL_GAME') => ({ subject_type, subject_id, subject_name: subject_id, metric, time_period });
  const config = (participant_1: object, participant_2: object, more = {}) => ({ type: 'COMPARISON', participant_1, participant_2, operator: 'GREATER_THAN', ...more });
  const create = (value: object, more = {}) => boss.call('POST', '/api/admin/bets', { game_id: gameId, bet_type: 'COMPARISON', config: value, ...more });
  const edit = (value: object) => boss.call('PATCH', `/api/admin/bets/${bets[0]}`, { bet_type: 'COMPARISON', config: value });

  const winner = config(side('TEAM', '1'), side('TEAM', '2'));
  const refused = [
    await create(winner),
    await create(winner, { display_text_override: 'Something else' }),
    await create({ ...winner, spread: { direction: '-', value: 4.5 } }),
    await create(config(side('TEAM', '1', 'goals', 'P1'), side('TEAM', '2', 'goals', 'P1'))),
    await edit(winner),
  ];
  assert.deepEqual(refused.map((r) => [r.status, r.code]), Array(5).fill([400, 'SCORE_AGAINST_SCORE']));
  assert.equal(await prisma.bet.count(), 5);
  assert.equal((await prisma.bet.findUniqueOrThrow({ where: { id: bets[0] } })).betType, 'THRESHOLD');

  const fun = config(side('TEAM', '1', 'goals'), side('PLAYER', '9', 'shots'));
  assert.equal((await create(fun)).status, 200);
  assert.equal((await edit(fun)).status, 200);
});
