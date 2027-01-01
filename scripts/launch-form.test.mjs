// node --test scripts/
// The launch form thanks people only when their address was accepted. Nothing is really sent here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '..');

/** The page's own form code, with just enough of a page around it */
function open(file, fetch) {
  const html = readFileSync(join(root, file), 'utf8');
  const start = html.indexOf('// Waitlist Form Handler');
  const code = html.slice(start, html.indexOf("// Fetch and display today's bets", start));
  const ids = ['waitlist-form', 'email-input', 'form-error', 'form-subtext', 'thank-you-message'];
  const part = (id) => {
    const tag = html.match(new RegExp(`<[^>]*\\bid="${id}"[^>]*>`));
    assert.ok(tag, `${file} has no ${id}`);
    const classes = new Set((tag[0].match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/));
    return { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, shown: () => !classes.has('hidden') };
  };
  const parts = Object.fromEntries(ids.map((id) => [id, part(id)]));
  const button = { disabled: false, textContent: 'Get Notified' };
  const form = parts['waitlist-form'];
  let submit;
  form.addEventListener = (_, handler) => (submit = handler);
  form.querySelector = () => button;
  parts['email-input'].value = 'player@example.com';
  new Function('document', 'fetch', 'console', code)({ getElementById: (id) => parts[id] }, fetch, { error() {} });
  return { button, send: () => submit.call(form, { preventDefault() {} }), shown: (id) => parts[id].shown() };
}

for (const file of ['public/index.html', 'index.html']) {
  test(`${file}: thanks when the address was accepted`, async () => {
    const page = open(file, async () => ({ ok: true, status: 200 }));
    await page.send();
    assert.ok(page.shown('thank-you-message'));
    assert.ok(!page.shown('waitlist-form') && !page.shown('form-error'));
  });

  for (const [name, answer] of [
    ['refused', async () => ({ ok: false, status: 422 })],
    ['not sent', async () => { throw new TypeError('Failed to fetch'); }],
  ]) {
    test(`${file}: says to try again when it was ${name}, and trying again works`, async () => {
      let reply = answer;
      const page = open(file, () => reply());
      assert.ok(!page.shown('form-error') && !page.shown('thank-you-message'));
      await page.send();
      assert.ok(page.shown('form-error') && page.shown('waitlist-form'));
      assert.ok(!page.shown('thank-you-message'));
      assert.deepEqual(page.button, { disabled: false, textContent: 'Get Notified' });
      reply = async () => ({ ok: true, status: 200 });
      await page.send();
      assert.ok(page.shown('thank-you-message') && !page.shown('form-error'));
    });
  }
}
