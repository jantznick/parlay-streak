/** Accounts over real requests, in a real, throwaway Postgres. Skipped without TEST_DATABASE_URL. */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { getLeaderboard } from '../src/services/leaderboard.service';
import { LEADERBOARDS } from '../../shared/types';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);
const PASSWORD = 'right-password';
let server: any;
let base = '';

before(async () => {
  if (!url) return;
  process.env.DATABASE_URL = url; // before the app is loaded: it connects by itself
  Object.assign(process.env, { NODE_ENV: 'development', RESEND_API_KEY: '' }); // no mail is ever sent from here, only logged
  server = (await import('../src/app')).default;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
beforeEach(async () => {
  if (!url) return;
  await prisma.session.deleteMany();
  await prisma.game.deleteMany();
  await prisma.user.deleteMany();
});
after(async () => {
  if (!url) return;
  await prisma.$disconnect();
  await (await import('../src/config/database')).default.$disconnect();
  server.closeAllConnections();
  server.close();
});

async function call(method: string, path: string, { cookie, ...body }: Record<string, any> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

const addUser = async (username: string) =>
  prisma.user.create({
    data: { username, email: `${username}@example.com`, emailVerified: true, passwordHash: await bcrypt.hash(PASSWORD, 4) },
  });
const signIn = async (username: string, password = PASSWORD) =>
  call('POST', '/auth/login', { email: `${username}@example.com`, password });

test('deleting an account leaves nothing of the player, and everyone else alone', options, async () => {
  const [ann, bob] = [await addUser('ann'), await addUser('bob')];
  const game = await prisma.game.create({ data: { sport: 'BASKETBALL', homeTeam: 'Home', awayTeam: 'Away', startTime: new Date() } });
  const by = { id: ann.id, username: 'ann' };
  const bet = await prisma.bet.create({
    data: {
      gameId: game.id, betType: 'COMPARISON', displayText: 'test', outcome: 'win', resolvedAt: new Date(),
      metadata: { kept: 1, settledByHand: { reason: 'r', by }, corrections: [{ reason: 'a', by }, { reason: 'b', by: { id: bob.id, username: 'bob' } }] },
    },
  });
  for (const { id } of [ann, bob]) {
    await prisma.user.update({ where: { id }, data: { currentStreak: 3, longestStreak: 3, totalPointsEarned: 3 } });
    const parlay = await prisma.parlay.create({ data: { userId: id, betCount: 2, parlayValue: 2, status: 'won' } });
    const pick = { userId: id, betId: bet.id, selectedSide: 'participant_1', status: 'resolved', outcome: 'win' };
    await prisma.userBetSelection.create({ data: { ...pick, parlayId: parlay.id } });
    const single = await prisma.userBetSelection.create({ data: pick });
    await prisma.streakHistory.create({
      data: { userId: id, selectionId: single.id, oldStreak: 2, newStreak: 3, changeAmount: 1, changeType: 'single_win', eventTime: new Date() },
    });
    await prisma.authToken.create({ data: { userId: id, token: `t-${id}`, tokenType: 'magic_link', expiresAt: new Date() } });
  }
  const [phone, laptop, bobs] = [await signIn('ann'), await signIn('ann'), await signIn('bob')];

  assert.equal((await call('DELETE', '/auth/account', { cookie: phone.cookie })).status, 200);

  // Every table, read as text: the id, name and address are nowhere
  const tables = await prisma.$queryRaw<Array<{ name: string }>>`
    SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
  assert.ok(tables.length > 8);
  for (const { name } of tables) {
    const text = JSON.stringify(await prisma.$queryRawUnsafe(`SELECT t::text AS row FROM "${name}" t`));
    assert.ok(!text.includes(ann.id) && !/\bann\b/.test(text), `something of the player is left in ${name}`);
  }
  for (const board of LEADERBOARDS) {
    const { entries } = await getLeaderboard(prisma, board);
    assert.deepEqual(entries.map((entry) => entry.username), ['bob'], board);
  }
  const left = (await prisma.bet.findUniqueOrThrow({ where: { id: bet.id } })).metadata as any;
  assert.equal(left.kept, 1);
  assert.deepEqual([left.settledByHand.reason, left.corrections[0].reason, left.corrections[1].by.username], ['r', 'a', 'bob']);

  for (const { cookie } of [phone, laptop]) assert.equal((await call('GET', '/auth/me', { cookie })).status, 401);
  assert.equal((await signIn('ann')).status, 401);
  assert.equal((await call('GET', '/auth/me', { cookie: bobs.cookie })).status, 200);
  assert.equal(await prisma.userBetSelection.count({ where: { userId: bob.id } }), 2);
});

test('only someone signed in can delete, and a page of another site cannot', options, async () => {
  await addUser('ann');
  const { cookie } = await signIn('ann');
  assert.equal((await call('DELETE', '/auth/account')).status, 401);
  const res = await fetch(`${base}/auth/account`, { method: 'DELETE', headers: { cookie: cookie!, origin: 'https://evil.test' } });
  assert.equal(res.status >= 400, true);
  assert.equal(await prisma.user.count(), 1);
});

test('a session left over from a deleted player is refused and the server stays up', options, async () => {
  const ann = await addUser('ann');
  const { cookie } = await signIn('ann');
  await prisma.user.delete({ where: { id: ann.id } }); // not by the app, so the session is still there
  assert.equal((await call('PATCH', '/auth/profile/username', { cookie, username: 'ann2' })).status, 401);
  assert.equal((await call('DELETE', '/auth/account', { cookie })).status, 401);
});

test('a new password signs out every device', options, async () => {
  const ann = await addUser('ann');
  const { cookie } = await signIn('ann');
  await prisma.authToken.create({
    data: { userId: ann.id, token: 'reset', tokenType: 'password_reset', expiresAt: new Date(Date.now() + 60_000) },
  });
  const reset = await call('POST', '/auth/reset-password', { token: 'reset', password: 'new-password', confirmPassword: 'new-password' });
  assert.equal(reset.status, 200);
  assert.equal((await call('GET', '/auth/me', { cookie })).status, 401);
});

test('no account under 18, in any way of signing up, and the age is not kept', options, async () => {
  const signUp = (username: string, more: object) =>
    call('POST', '/auth/register', { username, email: `${username}@example.com`, password: PASSWORD, ...more });
  const link = (username: string, more: object = {}) =>
    call('POST', '/auth/magic-link/request', { email: `${username}@example.com`, ...more });

  for (const more of [{}, { age: '' }, { age: null }, { age: 'x' }, { age: 17 }, { age: '17' }, { age: 17.9 }, { age: -18 }, { age: 999 }]) {
    const refused = await signUp('kid', more);
    assert.deepEqual([refused.status, refused.cookie], [400, undefined], JSON.stringify(more));
  }
  assert.match((await signUp('kid', { age: 17 })).body.error.message, /18 and older/);
  assert.match((await link('kid', { age: 17 })).body.error.message, /18 and older/);
  assert.match((await link('kid')).body.error.message, /sign up first/); // the sign-in page
  assert.equal(await prisma.user.count(), 0);

  assert.equal((await signUp('ann', { age: 18 })).status, 201);
  assert.equal((await link('bob', { age: '47' })).body.error.code, 'EMAIL_NOT_SENT'); // accepted, and the link is in the log
  assert.equal((await link('ann')).body.error.code, 'EMAIL_NOT_SENT'); // an account that is there needs no age
  const rows = await prisma.$queryRaw<Array<{ row: any }>>`SELECT to_jsonb(u) AS row FROM users u`;
  assert.equal(rows.length, 2);
  for (const { row } of rows) {
    assert.ok(row.age_confirmed_at);
    assert.deepEqual(Object.keys(row).filter((name) => /age|birth/.test(name)), ['age_confirmed_at']);
  }
});
