import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createSign, generateKeyPairSync } from 'crypto';
import { houseLoginEmail } from '../src/utils/houseLogin';

const NOW = new Date('2026-12-27T12:00:00Z');
const seconds = NOW.getTime() / 1000;
const ISSUER = 'https://login.test/application/o/game/';
const good = { iss: ISSUER, aud: 'this-app', exp: seconds + 60, email: 'Me@Example.com' };
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const sign = (claims: object, secret = 'secret', header: object = { alg: 'HS256' }) => {
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};
const emailOf = (token: any, more = {}) => houseLoginEmail({ headers: { 'x-authentik-jwt': token, ...more } }, NOW);

beforeEach(() => {
  Object.assign(process.env, { NODE_ENV: 'staging', HOUSE_LOGIN_ISSUER: ISSUER, HOUSE_LOGIN_AUDIENCE: 'this-app', HOUSE_LOGIN_SECRET: 'secret' });
});

test('a valid token gives its address', () => {
  assert.equal(emailOf(sign(good)), 'me@example.com');
  assert.equal(emailOf(sign({ ...good, aud: ['this-app', 'x'] })), 'me@example.com');
});

test('a made-up plain header is never read', () => {
  assert.equal(emailOf(undefined, { 'x-authentik-email': 'me@example.com' }), null);
  assert.equal(emailOf(sign({ ...good, email: undefined }), { 'x-authentik-email': 'me@example.com' }), null);
});

test('a token that is unsigned, or signed in another way, is refused', () => {
  const [, body] = sign(good).split('.');
  assert.equal(emailOf(`${b64({ alg: 'none' })}.${body}.`), null);
  assert.equal(emailOf(`${b64({ alg: 'HS256' })}.${body}.`), null);
  assert.equal(emailOf(sign(good, 'secret', { alg: 'none' })), null);
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rs = `${b64({ alg: 'RS256' })}.${body}`;
  assert.equal(emailOf(`${rs}.${createSign('RSA-SHA256').update(rs).sign(privateKey, 'base64url')}`), null);
});

test('a wrong key, an expired token, another app or another issuer is refused', () => {
  assert.equal(emailOf(sign(good, 'other')), null);
  assert.equal(emailOf(sign({ ...good, exp: seconds - 1 })), null);
  assert.equal(emailOf(sign({ ...good, exp: undefined })), null);
  assert.equal(emailOf(sign({ ...good, aud: 'other-app' })), null);
  assert.equal(emailOf(sign({ ...good, iss: 'https://evil.test/' })), null);
  const [header, , signature] = sign(good).split('.');
  assert.equal(emailOf(`${header}.${b64({ ...good, email: 'boss@example.com' })}.${signature}`), null);
  for (const junk of ['', 'x', 'a.b.c', ['a', 'b']]) assert.equal(emailOf(junk), null);
});

test('off when a setting is missing, and always in production', () => {
  for (const name of ['HOUSE_LOGIN_ISSUER', 'HOUSE_LOGIN_AUDIENCE', 'HOUSE_LOGIN_SECRET']) {
    const kept = process.env[name];
    process.env[name] = '';
    assert.equal(emailOf(sign(good, '')), null);
    assert.equal(emailOf(sign(good)), null);
    process.env[name] = kept;
  }
  process.env.NODE_ENV = 'production';
  assert.equal(emailOf(sign(good)), null);
});
