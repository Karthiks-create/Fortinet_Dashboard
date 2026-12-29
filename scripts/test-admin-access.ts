/** Administrator access for paid data: the pass, its limits, and that every paid route asks for it. Offline. */
import './no-local-data';
import assert from 'node:assert/strict'
import fs from 'node:fs'

const environment = process.env as Record<string, string | undefined>; for (const name of Object.keys(environment)) if (/^(?:SHARED_|KV_|UPSTASH_|VERCEL|LOGIN_|ADMIN_)/.test(name)) delete environment[name]
let passed = 0; let failures = 0
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`) } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`) } }
const read = (file: string) => fs.readFileSync(file, 'utf8')

async function main() {
  const { adminConfigured, adminCookieOptions, createAdminPass, readAdminPass, verifyAdminPassword } = await import('../lib/admin-access'); const limiter = await import('../lib/login-limiter')
  Object.assign(environment, { AUTH_SESSION_SECRET: 'invented-session-secret-of-40-characters', DEMO_SHARED_PASSWORD: 'dashboard-password-1' })
  await test('Without its own strong password nobody is an administrator', () => {
    for (const value of [undefined, '', 'short', 'dashboard-password-1']) { if (value === undefined) delete environment.ADMIN_REFRESH_PASSWORD; else environment.ADMIN_REFRESH_PASSWORD = value; assert.equal(adminConfigured(), false, String(value)); assert.equal(verifyAdminPassword(value ?? ''), false); assert.equal(readAdminPass(createAdminPass('a').value, 'a'), null) }
    environment.ADMIN_REFRESH_PASSWORD = 'administrator-password-1'; assert.equal(adminConfigured(), true); assert.equal(verifyAdminPassword('administrator-password-1'), true); for (const wrong of ['dashboard-password-1', '', 'administrator-password-2']) assert.equal(verifyAdminPassword(wrong), false)
  })
  await test('A pass belongs to one session, ends after 15 minutes, cannot be changed and ends with a new password', () => {
    const now = Date.parse('2026-12-29T10:00:00Z'); const pass = createAdminPass('session-a', now); assert.equal(readAdminPass(pass.value, 'session-a', now), now / 1000 + 900); assert.equal(readAdminPass(pass.value, 'session-b', now), null); assert.equal(readAdminPass(pass.value, 'session-a', now + 900_000), null)
    const [end, signature] = pass.value.split('.'); for (const forged of [`${Number(end) + 600}.${signature}`, `${end}.`, end, 'x.y', `${end}.${signature}x`]) assert.equal(readAdminPass(forged, 'session-a', now), null, forged); environment.ADMIN_REFRESH_PASSWORD = 'administrator-password-3'; assert.equal(readAdminPass(pass.value, 'session-a', now), null)
    const cookie = adminCookieOptions(); assert.deepEqual([cookie.httpOnly, cookie.sameSite, cookie.path, cookie.maxAge], [true, 'strict', '/api', 900])
  })
  await test('Five wrong attempts lock administrator access only; signing in still works', async () => {
    for (let count = 0; count < 5; count += 1) { assert.equal(await limiter.admitLogin('client', limiter.ADMIN_ATTEMPTS), 0); await limiter.loginFailed('client', limiter.ADMIN_ATTEMPTS) } assert(await limiter.admitLogin('client', limiter.ADMIN_ATTEMPTS) > 0); assert.equal(await limiter.admitLogin('client'), 0); assert.equal(await limiter.admitLogin('other', limiter.ADMIN_ATTEMPTS), 0)
  })
  await test('Every route that can cost units checks the session, then the administrator, before anything else', () => {
    for (const file of ['app/api/ahrefs/refresh/route.ts', 'app/api/semrush/live/route.ts', 'app/api/semrush/balance/route.ts']) { const post = read(file).split('export async function POST')[1]; const at = ['await requireAuth()', 'if (denied) return denied', 'await requireAdmin()', 'if (blocked) return blocked', 'req.json()'].map(text => post.indexOf(text)); assert(at.every((value, index) => value > (index ? at[index - 1] : 0)), `${file}: ${at}`) }
    const files = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(`${directory}/${item.name}`) : [`${directory}/${item.name}`]); const buyers = files('app').filter(file => /refreshDataset|retrieveSemrush|executeReport|ahrefsPaid/.test(read(file))); assert.deepEqual(buyers.sort(), ['app/api/ahrefs/refresh/route.ts', 'app/api/semrush/live/route.ts']); assert(/'\/api\/admin\/session'/.test(read('cloudflare/worker.ts')))
    assert(!/fetch\(|onClick/.test(read('components/approved/PaidRequestCard.tsx')), 'an answer only names the cost'); assert.deepEqual(JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')).triggers.crons, [], 'nothing paid is scheduled')
  })
  console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1
}
void main()
