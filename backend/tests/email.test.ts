/** What the server log shows about emails. Each case runs in its own process, so everything it prints is seen. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ADDRESS = 'player@example.com';
const LINK = 'https://app.example.com/verify?token=secret-token';

/** Sends all four kinds of email, with `answer` in place of the internet, and returns all output */
function logOf(env: Record<string, string>, answer = "throw new Error('no internet in tests')") {
  const script = `
    globalThis.fetch = async () => { console.log('ASKED RESEND'); ${answer} };
    const mail = require('./src/utils/email');
    (async () => {
      await mail.sendMagicLinkEmail('${ADDRESS}', '${LINK}');
      await mail.sendVerificationEmail('${ADDRESS}', '${LINK}');
      await mail.sendPasswordResetEmail('${ADDRESS}', '${LINK}');
      await mail.sendWelcomeEmail('${ADDRESS}', 'player-name');
    })();`;
  const run = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', '-e', script], {
    cwd: join(__dirname, '..'),
    env: { PATH: process.env.PATH, APP_URL: 'https://app.example.com', ...env } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
  });
  const log = run.stdout + run.stderr;
  assert.equal(run.status, 0, log);
  return log;
}
const count = (log: string, text: string) => log.split(text).length - 1;
function assertPrivate(log: string) {
  for (const secret of [ADDRESS, LINK, 'secret-token', 'player-name']) assert.ok(!log.includes(secret), `${secret} is in the log:\n${log}`);
}

const refusal = `return new Response(JSON.stringify({ name: 'validation_error', message: 'Not allowed: ${ADDRESS} ${LINK}' }), { status: 403 });`;

for (const key of ['', 're_your_api_key_here']) {
  test(`production without an email key (${key || 'empty'}): the log says so, with no address or link`, () => {
    const log = logOf({ NODE_ENV: 'production', RESEND_API_KEY: key });
    assertPrivate(log);
    assert.equal(count(log, 'email not sent: RESEND_API_KEY is not configured'), 4);
    assert.equal(count(log, 'ASKED RESEND'), 0);
  });
}

for (const [name, answer, reason] of [
  ['refuses', refusal, 'validation_error'],
  ['cannot be reached', `throw new Error('failed for ${ADDRESS} ${LINK}');`, 'application_error'],
]) {
  test(`production when the email service ${name}: no address or link in the log, and not called sent`, () => {
    const log = logOf({ NODE_ENV: 'production', RESEND_API_KEY: 're_test' }, answer);
    assertPrivate(log);
    assert.equal(count(log, 'ASKED RESEND'), 4);
    assert.equal(count(log, `email not sent: Resend answered ${reason}`), 4);
    assert.equal(count(log, 'sent via Resend'), 0);
  });
}

test('production when the email is accepted: sent, and still no address or link', () => {
  const log = logOf({ NODE_ENV: 'production', RESEND_API_KEY: 're_test' }, "return new Response(JSON.stringify({ id: '1' }), { status: 200 });");
  assertPrivate(log);
  assert.equal(count(log, 'sent via Resend'), 4);
});

for (const setting of ['development', 'staging']) {
  test(`${setting} without an email key writes its links to the log and sends nothing`, () => {
    const log = logOf({ NODE_ENV: setting, RESEND_API_KEY: '' });
    assert.equal(count(log, LINK), 3);
    assert.equal(count(log, ADDRESS), 4);
    assert.equal(count(log, 'ASKED RESEND'), 0);
  });
}

test('staging with an email key sends, and logs no address or link', () => {
  const log = logOf({ NODE_ENV: 'staging', RESEND_API_KEY: 're_test' }, "return new Response(JSON.stringify({ id: '1' }), { status: 200 });");
  assertPrivate(log);
  assert.equal(count(log, 'sent via Resend'), 4);
});

for (const setting of [undefined, '', 'Staging', 'stagin', 'Development', 'test']) {
  test(`NODE_ENV ${setting === undefined ? 'missing' : `"${setting}"`} counts as production: no address or link in the log`, () => {
    const log = logOf({ ...(setting === undefined ? {} : { NODE_ENV: setting }), RESEND_API_KEY: '' });
    assertPrivate(log);
    assert.equal(count(log, 'email not sent: RESEND_API_KEY is not configured'), 4);
  });
}
