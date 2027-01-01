/** The app set up as in production, in a real, throwaway Postgres: sign-in limits, no test sign-in. Skipped without TEST_DATABASE_URL. */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';

const url = process.env.TEST_DATABASE_URL;
const options = { skip: url ? false : 'TEST_DATABASE_URL is not set' };
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : (undefined as unknown as PrismaClient);
const PASSWORD = 'right-password';
let server: any;
let base = '';

/** The email service, in place of the internet: takes every email, or refuses them */
let refuses = false;
let asked = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (to, init) => {
  if (!String(to).startsWith('https://api.resend.com')) return realFetch(to, init);
  asked++;
  return refuses
    ? new Response(JSON.stringify({ name: 'validation_error', message: 'no' }), { status: 403 })
    : new Response(JSON.stringify({ id: '1' }), { status: 200 });
};

before(async () => {
  if (!url) return;
  // Before the app is loaded: it reads these by itself
  Object.assign(process.env, { DATABASE_URL: url, NODE_ENV: 'production', RESEND_API_KEY: 're_test', ADMIN_EMAILS: 'boss@example.com' });
  server = (await import('../src/app')).default;
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth`;
});
beforeEach(async () => {
  if (!url) return;
  Object.assign(process.env, { NODE_ENV: 'production', RESEND_API_KEY: 're_test' });
  refuses = false;
  asked = 0;
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
});
after(async () => {
  if (!url) return;
  await prisma.$disconnect();
  await (await import('../src/config/database')).default.$disconnect();
  server.closeAllConnections();
  server.close();
});

/** The proxy in front adds the visitor's address at the end of x-forwarded-for; what is before it can be made up */
async function post(path: string, body: object, from: string, { cookie = '', method = 'POST' } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-forwarded-proto': 'https', 'x-forwarded-for': from, cookie },
    body: JSON.stringify(body),
  });
  const answer = (await res.json()) as any;
  return { status: res.status, answer, error: answer.error, cookie: res.headers.get('set-cookie')?.split(';')[0], retry: res.headers.get('retry-after') };
}
const addUser = async (username: string) =>
  prisma.user.create({
    data: { username, email: `${username}@example.com`, emailVerified: true, passwordHash: await bcrypt.hash(PASSWORD, 4) },
  });
const signIn = (email: string, password: string, from: string) => post('/login', { email, password }, from);

test('an account: 5 wrong passwords, from any address and however the email is written', options, async () => {
  await addUser('ann');
  await addUser('bob');
  for (let i = 0; i < 4; i++) assert.equal((await signIn('ann@example.com', 'wrong', `10.0.0.${i}`)).status, 401);
  for (let i = 0; i < 8; i++) assert.equal((await signIn('ann@example.com', PASSWORD, '10.0.0.9')).status, 200); // right ones do not count
  assert.equal((await signIn(' ANN@example.com ', 'wrong', '10.0.0.5')).status, 401);

  const stopped = await signIn('ann@example.com', PASSWORD, '10.0.0.6');
  assert.equal(stopped.status, 429);
  assert.equal(stopped.error.code, 'TOO_MANY_REQUESTS');
  assert.match(stopped.error.message, /^Too many wrong passwords\. Wait 15 minutes /);
  assert.ok(Number(stopped.retry) > 800);
  assert.equal((await signIn('bob@example.com', PASSWORD, '10.0.0.6')).status, 200);
});

test('many wrong passwords at the same moment do not slip through', options, async () => {
  await addUser('cat');
  const all = await Promise.all([...Array(15)].map((_, i) => signIn('cat@example.com', 'wrong', `10.0.1.${i}`)));
  assert.equal(all.filter(({ status }) => status === 401).length, 5);
});

test('a connection: 20 wrong passwords over many accounts, and a made-up address does not help', options, async () => {
  await addUser('dan');
  for (let i = 0; i < 20; i++) assert.equal((await signIn(`nobody${i}@example.com`, 'wrong', `1.1.1.${i}, 10.0.2.1`)).status, 401);
  assert.equal((await signIn('dan@example.com', PASSWORD, '9.9.9.9, 10.0.2.1')).status, 429);
  assert.equal((await signIn('dan@example.com', PASSWORD, '10.0.2.2')).status, 200);
});

test('mails to one address: 5 an hour, sign-up, magic link and forgotten password together', options, async () => {
  const email = 'eve@example.com';
  const signUp = { username: 'eve', email, password: PASSWORD, age: 30 };
  assert.equal((await post('/register', { ...signUp, username: 'e' }, '10.0.3.1')).status, 400); // no mail, so not counted
  assert.equal((await post('/register', signUp, '10.0.3.1')).status, 201);
  for (const [i, path] of ['/magic-link/request', '/forgot-password', '/magic-link/request', '/forgot-password'].entries()) {
    assert.equal((await post(path, { email }, `10.0.3.${i + 2}`)).status, 200);
  }
  const before = await prisma.authToken.count();
  for (const path of ['/magic-link/request', '/forgot-password']) assert.equal((await post(path, { email }, '10.0.3.9')).status, 429);
  assert.equal(await prisma.authToken.count(), before);
  assert.equal((await post('/magic-link/request', { email: 'fay@example.com', age: 30 }, '10.0.3.9')).status, 200);
});

test('mails from one connection: 20 an hour, whoever they are for', options, async () => {
  for (let i = 0; i < 20; i++) assert.equal((await post('/forgot-password', { email: `x${i}@example.com` }, '10.0.4.1')).status, 200);
  assert.equal((await post('/magic-link/request', { email: 'new@example.com' }, '10.0.4.1')).status, 429);
  assert.equal(await prisma.user.count(), 0);
});

test('signed in: the old password cannot be guessed, and mails are limited', options, async () => {
  await addUser('gil');
  const { cookie } = await signIn('gil@example.com', PASSWORD, '10.0.5.1');
  const change = (currentPassword: string) =>
    post('/profile/password', { currentPassword, newPassword: 'new-password', confirmPassword: 'new-password' }, '10.0.5.1', { cookie, method: 'PATCH' });
  for (let i = 0; i < 5; i++) assert.equal((await change('wrong')).status, 400);
  assert.equal((await change(PASSWORD)).status, 429);

  await prisma.user.updateMany({ data: { emailVerified: false } });
  for (let i = 0; i < 5; i++) assert.equal((await post('/verify-email/resend', {}, '10.0.5.1', { cookie })).status, 200);
  assert.equal((await post('/verify-email/resend', {}, '10.0.5.1', { cookie })).status, 429);
});

test('the admin test sign-in is off, also when NODE_ENV is missing or misspelled', options, async () => {
  const count = () => Promise.all([prisma.user.count(), prisma.session.count()]);
  const tryIt = async (path: string, from: string) => {
    const answer = await post(path, { email: 'boss@example.com', NODE_ENV: 'development' }, from);
    return [answer.status, answer.cookie];
  };
  try {
    for (const setting of ['production', undefined, '', 'Production', 'Development', 'staging', 'test']) {
      if (setting === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = setting;
      assert.deepEqual(await tryIt('/dev-login-admin', '10.0.6.1'), [403, undefined], String(setting));
      assert.deepEqual(await count(), [0, 0]); // no admin made either
    }
    process.env.NODE_ENV = 'production';
    await addUser('boss'); // an admin who is already there cannot be entered either
    assert.deepEqual(await tryIt('/dev-login-admin', '10.0.6.1'), [403, undefined]);
    assert.deepEqual(await tryIt('/dev-login-admin/', '10.0.6.1'), [403, undefined]);
    assert.deepEqual(await count(), [1, 0]);
  } finally {
    process.env.NODE_ENV = 'production';
  }
});

const NOT_SENT = { message: 'We could not send the email. Please try again in a few minutes.', code: 'EMAIL_NOT_SENT' };
const noKey = () => { process.env.RESEND_API_KEY = ''; };
const refused = () => { refuses = true; };

for (const [name, fail] of [['refuses', refused], ['has no key', noKey]] as const) {
  const from = name === 'refuses' ? '10.0.7.1' : '10.0.7.2';
  const email = `hal@${name.replace(/ /g, '')}.example.com`;

  test(`the email service ${name}: signing up, confirming and a magic link say so, and can be tried again`, options, async () => {
    fail();
    const signUp = await post('/register', { username: 'hal', email, password: PASSWORD, age: 30 }, from);
    assert.equal(signUp.status, 201); // the account is there, only the email is not
    assert.deepEqual([signUp.answer.data.emailSent, signUp.answer.data.message], [false, NOT_SENT.message]);
    const { cookie } = signUp;
    const again = () => post('/verify-email/resend', {}, from, { cookie });
    const link = (to: string, more = {}) => post('/magic-link/request', { email: to, ...more }, from);
    for (const answer of [await again(), await link(email)]) assert.deepEqual([answer.status, answer.error], [503, NOT_SENT]);

    // A new account by magic link is taken back, so the same name and address can still sign up
    const ida = { username: 'ida', age: 30 };
    assert.deepEqual((await link(`ida-${email}`, ida)).error, NOT_SENT);
    assert.equal(await prisma.user.count(), 1);

    await prisma.user.updateMany({ data: { emailVerified: true } }); // only a confirmed address can be changed
    const moved = await post('/profile/email', { email: `new-${email}` }, from, { cookie, method: 'PATCH' });
    assert.deepEqual([moved.status, moved.answer.data.emailSent, moved.answer.data.message], [200, false, NOT_SENT.message]);

    refuses = false;
    process.env.RESEND_API_KEY = 're_test';
    assert.equal((await again()).status, 200);
    assert.equal((await link(`new-${email}`)).status, 200);
    assert.equal((await link(`ida-${email}`, ida)).status, 200);
    assert.equal(await prisma.user.count(), 2);
  });

  test(`the email service ${name}: a password reset answers the same with and without an account`, options, async () => {
    await addUser('jan');
    fail();
    const [known, unknown] = [await post('/forgot-password', { email: 'jan@example.com' }, from), await post('/forgot-password', { email: 'nobody@example.com' }, from)];
    assert.deepEqual([known.status, known.answer], [unknown.status, unknown.answer]);
    assert.equal(known.status, name === 'refuses' ? 200 : 503);
    assert.equal(asked, name === 'refuses' ? 1 : 0); // it did try, for the one who has an account
  });
}

test('a copy that only logs its emails never says that one was sent', options, async () => {
  Object.assign(process.env, { NODE_ENV: 'staging', RESEND_API_KEY: '' });
  const from = '10.0.8.1';
  const signUp = await post('/register', { username: 'kim', email: 'kim@example.com', password: PASSWORD, age: 30 }, from);
  assert.equal(signUp.answer.data.emailSent, false);
  assert.match(signUp.answer.data.message, /sends no emails/);
  for (const [path, email] of [['/magic-link/request', 'kim@example.com'], ['/forgot-password', 'kim@example.com'], ['/forgot-password', 'nobody@example.com']]) {
    const { status, error } = await post(path, { email }, from);
    assert.deepEqual([status, error.code], [503, 'EMAIL_NOT_SENT']);
    assert.match(error.message, /sends no emails/);
  }
  assert.equal(asked, 0);
  assert.equal(await prisma.authToken.count({ where: { tokenType: { in: ['magic_link', 'password_reset'] } } }), 2); // the links work
});
