#!/usr/bin/env node
// Builds the website: copies public/ to OUT and fills in the addresses.
//   VITE_API_URL=... VITE_APP_URL=... VITE_CONTACT_DOMAIN=... [VITE_ANALYTICS_URL=...] node scripts/build-site.mjs OUT
// A page writes %VITE_APP_URL% where an address belongs. A missing variable stops the build.
import { cpSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const out = resolve(process.argv[2] ?? 'dist-site');
if (source === out || source.startsWith(out + '/')) throw new Error('OUT must not be public/ or a folder above it');

const missing = new Set();
const fill = (text) =>
  text.replace(/%(VITE_[A-Z_]+)%/g, (whole, name) => {
    const value = process.env[name];
    if (!value && name === 'VITE_ANALYTICS_URL') return ''; // Optional: no visitor counts without it
    if (!value) missing.add(name);
    return value ? value.replace(/\/+$/, '') : whole;
  });

rmSync(out, { recursive: true, force: true });
cpSync(source, out, { recursive: true, filter: (file) => !file.endsWith('.md') });
for (const name of readdirSync(out, { recursive: true })) {
  const file = join(out, name);
  if (statSync(file).isFile() && /\.(html|js)$/.test(name)) writeFileSync(file, fill(readFileSync(file, 'utf8')));
}
if (missing.size) {
  rmSync(out, { recursive: true, force: true });
  console.error(`build-site: set ${[...missing].join(', ')}`);
  process.exit(1);
}
console.log(`build-site: wrote ${out}`);
