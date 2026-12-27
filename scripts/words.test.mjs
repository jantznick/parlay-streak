// node --test scripts/   (needs npm ci in frontend/, for the TypeScript parser)
// Parlay Streak is a game, not gambling (docs/PRODUCT_OVERVIEW.md, "What this is"): nothing a player can read
// talks about bets or gambling. Names inside the code, API paths and log lines may.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '..');
const ts = createRequire(join(root, 'frontend/'))('typescript');

const WORDS =
  /\b(bets?|betting|bettors?|wager\w*|gambl\w*|odds|sportsbooks?|bookmakers?|casinos?|money ?lines?|point spreads?|payouts?|jackpots?|real money|parlay betting|responsible gaming)\b/i;
/** Every pick is a prop: never who wins, or by how much */
const SCORE_AGAINST_SCORE = /\b(who wins|which team (will )?wins?|(team|warriors|lakers|united) to win|wins? by|quick winner|select winner|winner pick|spreads?)\b|\bML\b/i;

const files = (...patterns) => execFileSync('git', ['ls-files', '-co', '--exclude-standard', ...patterns], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

/** Text and the attributes people see or hear, with the place of each */
function* visibleInHtml(source) {
  const page = source.replace(/<!--[\s\S]*?-->|<style[\s\S]*?<\/style>/g, (all) => all.replace(/[^\n]/g, ' '));
  const withoutScripts = page.replace(/<script[\s\S]*?<\/script>/g, (all) => all.replace(/[^\n]/g, ' '));
  for (const m of withoutScripts.matchAll(/>([^<>]+)</g)) yield [m.index, m[1]];
  for (const m of page.matchAll(/\b(?:title|alt|placeholder|aria-label|content)="([^"]*)"/g)) yield [m.index, m[1]];
  for (const m of page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    for (const [at, text] of visibleInCode(m[1], 'page.js')) yield [m.index + m[0].indexOf('>') + 1 + at, text];
  }
}

const isPath = (text) => /^(https?:\/)?[./#%@]/.test(text.trim());
/** A lone word in small letters is a key or an id, except where it is shown */
const isKey = (text) => /^[\w.:…-]+$/.test(text) && !/^[A-Z]/.test(text);

function* visibleInCode(source, name) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, /x$/.test(name) ? ts.ScriptKind.TSX : undefined);
  const found = [];
  const add = (node, text) => found.push([node.getStart(file), text]);
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText(file);
      if (/^(logger|console)\.|^require$|querySelector|getElementById|\$(query|execute)Raw/.test(called)) return;
    }
    if (ts.isTaggedTemplateExpression(node)) return; // SQL
    if (ts.isJsxAttribute(node) && /^(className|key|id|to|href)$/.test(node.name.getText(file))) return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      const text = [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join('…');
      if (text.includes('<')) for (const [, inner] of visibleInHtml(`>${text}<`)) add(node, inner);
      else if (!isPath(text) && !isKey(text)) add(node, text);
    } else if (ts.isStringLiteralLike(node) && !isPath(node.text)) {
      if (node.text.includes('</')) for (const [, inner] of visibleInHtml(node.text)) add(node, inner);
      else if (!isKey(node.text)) add(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  yield* found;
}

test('nothing a player can read talks about bets or gambling, or offers a pick on who wins', () => {
  const problems = [];
  const code = files('frontend/src/*.ts*', 'react-native/src/*.ts*', 'react-native/App.tsx', 'backend/src/*.ts', 'shared/*.ts', 'public/*.js');
  const pages = files('public/*.html', 'index.html', 'frontend/index.html');
  for (const file of [...code, ...pages]) {
    const source = readFileSync(join(root, file), 'utf8');
    for (const [at, text] of file.endsWith('.html') ? visibleInHtml(source) : visibleInCode(source, file)) {
      const word = text.match(WORDS) ?? text.match(SCORE_AGAINST_SCORE);
      if (word) problems.push(`${file}:${source.slice(0, at).split('\n').length}: "${text.trim().replace(/\s+/g, ' ').slice(0, 160)}"`);
    }
  }
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});
