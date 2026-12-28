/**
 * Runs after the OpenNext build: the prerendered pages and the icon become static files, which Cloudflare
 * serves without running the Worker. They hold no client data; the reports are loaded after sign-in.
 */
import { copyFile, readFile, writeFile } from 'node:fs/promises';

const built = '.next/server/app'; const assets = '.open-next/assets';
for (const [from, to] of [['index.html', 'index.html'], ['privacy.html', 'privacy.html'], ['icon.svg.body', 'icon.svg']]) await copyFile(`${built}/${from}`, `${assets}/${to}`);

const security = `  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'
  Referrer-Policy: strict-origin-when-cross-origin`;
await writeFile(`${assets}/_headers`, `/*\n${security}\n\n/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable\n`);

// OpenNext copies the values of the local .env files into the Worker. They are set as secrets in Cloudflare instead.
const settings = '.open-next/cloudflare/next-env.mjs';
await writeFile(settings, 'export const production = {};\nexport const development = {};\nexport const test = {};\n');
if (/=\s*{\s*"/.test(await readFile(settings, 'utf8'))) throw new Error('Local settings are still part of the Worker.');
console.log('Cloudflare: static pages, headers and settings prepared.');
