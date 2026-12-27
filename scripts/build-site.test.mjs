// node --test scripts/
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '..');
const build = (env) => {
  const out = join(mkdtempSync(join(tmpdir(), 'site-')), 'out');
  const run = spawnSync(process.execPath, ['scripts/build-site.mjs', out], { cwd: root, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  return { out, run };
};

test('the website is built for the addresses it is given', () => {
  const { out, run } = build({ VITE_API_URL: 'https://a.test/', VITE_APP_URL: 'https://b.test', VITE_CONTACT_DOMAIN: 'c.test' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(readFileSync(join(out, 'index.html'), 'utf8'), /fetch\(`https:\/\/a\.test\/api/);
  assert.match(readFileSync(join(out, '404.html'), 'utf8'), /href="https:\/\/b\.test\/login"/);
  assert.match(readFileSync(join(out, 'company/help.html'), 'utf8'), /mailto:support@c\.test/);
  assert.match(readFileSync(join(out, 'components/analytics.js'), 'utf8'), /const url = '';/);
  assert.equal(spawnSync('grep', ['-rl', '%VITE_', out]).status, 1);
});

test('a missing address stops the build and leaves nothing behind', () => {
  const { out, run } = build({ VITE_API_URL: 'https://a.test', VITE_CONTACT_DOMAIN: 'c.test' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /VITE_APP_URL/);
  assert.equal(existsSync(out), false);
});

test('the live address is only in the hosting set-up and the docs', () => {
  const files = execFileSync('git', ['grep', '-lF', 'parlaystreak.com'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(files.filter((f) => !f.endsWith('.md') && f !== 'render.yaml' && f !== 'scripts/build-site.test.mjs'), []);
});
