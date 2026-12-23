import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import { CodeChallengeMethod, OAuth2Client, UserRefreshClient } from 'google-auth-library';

/**
 * One-time Google sign-in for read-only Google Analytics 4 access.
 *
 *   npx tsx scripts/ga4-authorize.ts --client <OAuth client JSON> --project <Google Cloud project id> [--open] [--browser <program>] [--profile <Chrome or Edge profile folder>]
 *
 * Prints a start address on this computer, which forwards to Google and can be opened in any browser or
 * profile. Google's own pages cannot be copied to another browser: they belong to the session that opened them.
 * Credentials are saved only after the chosen account was able to read the property; until then the
 * existing ones stay, and another account can be tried from the same start address.
 *
 * Google's flow for desktop apps: system browser, callback on this computer only
 * (127.0.0.1, random port), PKCE and a random state. The refresh token goes to
 * .env.local (ignored by Git). No credential, code or token is ever printed.
 */
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const PROPERTY_ID = '332316616';
const ENV_FILE = path.resolve('.env.local');
const WAIT_MS = 30 * 60_000;

const option = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : undefined; };
const page = (title: string, text: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem"><h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body></html>`;

function openBrowser(url: string) {
  // The address is passed as one argument and never goes through a shell.
  const browser = option('browser'); const profile = option('profile');
  const [command, args] = browser ? [browser, [...(profile ? [`--profile-directory=${profile}`] : []), url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => console.log('The browser could not be opened.')).unref();
}

/** Changes only the GA4 lines of .env.local; every other line stays exactly as it was. */
function save(values: Record<string, string>) {
  const before = readFileSync(ENV_FILE, 'utf8'); const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const names = Object.keys(values); const isOurs = (line: string) => names.some(name => line.startsWith(`${name}=`));
  const kept = before.split(/\r?\n/).filter(line => !isOurs(line));
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  const after = [...kept, ...names.map(name => `${name}=${JSON.stringify(values[name])}`), ''].join(eol);
  const old = dotenv.parse(before); const now = dotenv.parse(after);
  for (const name of Object.keys(old)) if (!names.includes(name) && old[name] !== now[name]) throw new Error('.env.local was not changed: another setting would have been affected.');
  for (const name of names) if (now[name] !== values[name]) throw new Error('.env.local was not changed: a value could not be stored safely.');
  const temporary = path.resolve('.env.ga4-update.local'); // also ignored by Git
  writeFileSync(temporary, after, { mode: 0o600 }); renameSync(temporary, ENV_FILE);
}

async function main() {
  const file = option('client'); const project = option('project');
  if (!file || !project) throw new Error('Use --client <OAuth client JSON> --project <Google Cloud project id>.');
  const { installed } = JSON.parse(readFileSync(file, 'utf8')) as { installed?: { client_id: string; client_secret: string; project_id: string } };
  if (!installed?.client_id || !installed.client_secret) throw new Error('This is not a "Desktop app" OAuth client file.');
  if (installed.project_id !== project) throw new Error(`This file belongs to the project ${installed.project_id}, not ${project}.`);

  let finish!: () => void; let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  let own = ''; let saved = false;
  // Every sign-in gets its own state and PKCE verifier; only the newest one is accepted, once.
  let attempt: { state: string; codeVerifier: string; client: OAuth2Client } | null = null;
  const again = '<p><a href="/start">Try again with another Google account</a></p>';

  async function start() {
    const client = new OAuth2Client({ clientId: installed!.client_id, clientSecret: installed!.client_secret, redirectUri: own });
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync(); const state = randomBytes(24).toString('base64url');
    attempt = { state, codeVerifier, client };
    return client.generateAuthUrl({ access_type: 'offline', prompt: 'select_account consent', scope: [SCOPE], state, code_challenge: codeChallenge, code_challenge_method: CodeChallengeMethod.S256 });
  }
  /** Returns what the person should read; saves only when the property can be read. */
  async function complete(current: NonNullable<typeof attempt>, code: string): Promise<[string, string]> {
    const { tokens } = await current.client.getToken({ code, codeVerifier: current.codeVerifier });
    const scopes = (tokens.scope ?? '').split(' ').filter(Boolean);
    if (!scopes.includes(SCOPE)) return ['Analytics permission was not granted', `Nothing was saved. Please allow the read-only Analytics permission.${again}`];
    if (scopes.length > 1 || !tokens.refresh_token) return ['Sign-in could not be used', `Nothing was saved: ${tokens.refresh_token ? 'more than read-only Analytics access was granted' : 'Google sent no refresh token'}.${again}`];
    // The refresh token itself is tested, by reading the property's list of metrics.
    const check = new UserRefreshClient({ clientId: installed!.client_id, clientSecret: installed!.client_secret, refreshToken: tokens.refresh_token });
    try { await check.request({ url: `https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY_ID}/metadata`, timeout: 30_000 }); } catch (error) {
      const { status, data } = (error as { response?: { status?: number; data?: { error?: { status?: string } } } }).response ?? {};
      console.log(`Property check failed (${status ?? 'no answer'} ${data?.error?.status ?? ''}). Nothing was saved; waiting for another account.`);
      return status === 403 ? ['This account cannot read the property', `Google refused access to GA4 property ${PROPERTY_ID}. Nothing was saved.${again}`] : ['The property could not be checked', `Nothing was saved.${again}`];
    }
    save({ GA4_CLIENT_ID: installed!.client_id, GA4_CLIENT_SECRET: installed!.client_secret, GA4_REFRESH_TOKEN: tokens.refresh_token, GA4_PROPERTY_ID: PROPERTY_ID });
    const limited = (tokens as { refresh_token_expires_in?: number }).refresh_token_expires_in;
    console.log(`Authorized, and property ${PROPERTY_ID} can be read. Permission: analytics.readonly only. Refresh token saved to .env.local${limited ? `; Google limits it to ${Math.round(limited / 86_400)} days` : '; no expiry date reported by Google'}.`);
    saved = true;
    return ['Google Analytics is connected', 'This account can read the property. You can close this tab and return to the editor.'];
  }

  const server = createServer((request, response) => void (async () => {
    const { pathname, searchParams: query } = new URL(request.url ?? '/', 'http://127.0.0.1');
    const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
    const answer = (status: number, title: string, text: string) => response.writeHead(status, { ...headers, 'content-type': 'text/html; charset=utf-8' }).end(page(title, text));
    if (pathname === '/start' && !saved) return void response.writeHead(302, { ...headers, location: await start() }).end();
    if (!query.has('code') && !query.has('error')) return void answer(404, 'Nothing here', 'This address only receives the Google sign-in result.');
    const current = attempt;
    if (!current || query.get('state') !== current.state) return void answer(400, 'This sign-in has expired', `It is not the newest one.${again}`);
    attempt = null;
    if (query.has('error')) { console.log(`Google returned: ${query.get('error')!.replace(/[^\w-]/g, '').slice(0, 60)}. Waiting for another try.`); return void answer(200, 'Access was not granted', `Nothing was saved.${again}`); }
    try { const [title, text] = await complete(current, query.get('code')!); response.once('close', () => { if (saved) finish(); }); answer(200, title, text); } catch (error) { answer(500, 'The sign-in could not be completed', 'Return to the editor for details.'); fail(error as Error); }
  })());
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const timer = setTimeout(() => fail(new Error('No completed sign-in within 30 minutes; the existing credentials were kept.')), WAIT_MS);
  try {
    own = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if ((await fetch(own)).status !== 404) throw new Error('The callback listener on this computer does not answer.');
    console.log(`Ready. Open ${own}/start in the browser profile of the Google account that can read the GA4 property.`);
    if (process.argv.includes('--open') || option('browser')) openBrowser(`${own}/start`);
    await done;
  } finally { clearTimeout(timer); server.close(); server.closeAllConnections(); }
}

main().catch(error => {
  // Google's error code only; the full response could repeat request details.
  const code = (error as { response?: { data?: { error?: unknown } } }).response?.data?.error;
  console.error('Not authorized:', typeof code === 'string' ? code : error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
