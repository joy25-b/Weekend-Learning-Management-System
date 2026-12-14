import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createTestApi } from './test-helpers.js'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))

test('production bootstrap creates only the configured admin account', async (t) => {
  const { request, login } = await createTestApi(t, 'production-bootstrap', {
    NODE_ENV: 'production',
    INITIAL_ADMIN_EMAIL: 'first.admin@weekendschool.edu',
    INITIAL_ADMIN_PASSWORD: 'production-bootstrap-test-password',
  })

  const cookie = await login('first.admin@weekendschool.edu', 'production-bootstrap-test-password')
  const users = (await request('/admin/users', { cookie })).data.users
  assert.deepEqual(users.map(({ email, role }) => ({ email, role })), [{
    email: 'first.admin@weekendschool.edu',
    role: 'admin',
  }])

  const demoLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: 'admin@weekendschool.edu', password: 'Admin123!' },
  })
  assert.equal(demoLogin.status, 401)

  const catalog = await request('/catalog')
  assert.ok(catalog.data.subjects.length > 0)
  const providers = await request('/auth/providers')
  assert.deepEqual(providers.data, {
    googleEnabled: false,
    passwordRecoveryEnabled: false,
    demoAccountsEnabled: false,
  })
  const disabledGoogle = await request('/auth/google?grade=Grade%2010&subjects=')
  assert.equal(disabledGoogle.status, 503)
  const health = await request('/health')
  assert.equal(health.status, 200)
  assert.deepEqual(health.data, { status: 'ok' })
  assert.match(health.requestId, /^[0-9a-f-]{36}$/)
})

test('production refuses an empty database without explicit initial admin credentials', async (t) => {
  await assert.rejects(
    createTestApi(t, 'production-bootstrap-missing-admin', { NODE_ENV: 'production' }),
    /Set a valid INITIAL_ADMIN_EMAIL/,
  )
})

test('server refuses missing or weak JWT secrets in development mode', async (t) => {
  await assert.rejects(
    createTestApi(t, 'missing-node-env', { NODE_ENV: '' }),
    /NODE_ENV must be explicitly set to development, test, or production/,
  )
  await assert.rejects(
    createTestApi(t, 'missing-jwt-secret', { JWT_SECRET: '' }),
    /JWT_SECRET must be set to a random value of at least 32 bytes/,
  )
  await assert.rejects(
    createTestApi(t, 'weak-jwt-secret', { JWT_SECRET: 'predictable-secret' }),
    /JWT_SECRET must be set to a random value of at least 32 bytes/,
  )
})

test('demo accounts are not created during normal startup', async (t) => {
  const { request } = await createTestApi(t, 'no-auto-demo-seed', { SEED_DEMO_DATA: '' })
  const login = await request('/auth/login', {
    method: 'POST',
    body: { email: 'admin@weekendschool.edu', password: 'Admin123!' },
  })
  assert.equal(login.status, 401)
  const providers = await request('/auth/providers')
  assert.equal(providers.data.demoAccountsEnabled, false)
})

test('development advertises demo login helpers only after explicit seeding', async (t) => {
  const { request } = await createTestApi(t, 'explicit-demo-seed', { NODE_ENV: 'development' })
  const providers = await request('/auth/providers')
  assert.equal(providers.data.demoAccountsEnabled, true)
})

test('API can serve the built single-origin frontend without shadowing API routes', async (t) => {
  const frontendDirectory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-frontend-test-'))
  t.after(() => rm(frontendDirectory, { recursive: true, force: true }))
  await writeFile(path.join(frontendDirectory, 'index.html'), '<!doctype html><title>LMS production app</title>')
  await mkdir(path.join(frontendDirectory, 'assets'))
  await writeFile(path.join(frontendDirectory, 'assets', 'app.js'), 'window.ready = true')

  const { baseUrl } = await createTestApi(t, 'single-origin-frontend', {
    FRONTEND_BUILD_DIRECTORY: frontendDirectory,
    SEED_DEMO_DATA: '',
  })
  const origin = baseUrl.slice(0, -4)
  const frontendResponse = await fetch(`${origin}/`)
  assert.equal(frontendResponse.status, 200)
  assert.match(await frontendResponse.text(), /LMS production app/)
  const assetResponse = await fetch(`${origin}/assets/app.js`)
  assert.equal(await assetResponse.text(), 'window.ready = true')

  const unknownApiResponse = await fetch(`${baseUrl}/not-found`)
  assert.equal(unknownApiResponse.status, 404)
  assert.doesNotMatch(await unknownApiResponse.text(), /LMS production app/)
})

test('demo seed command is development-only and production refuses seeded demo accounts', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-demo-seed-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const databasePath = path.join(directory, 'demo.db')
  const seed = spawnSync(process.execPath, [path.join(serverDirectory, 'seed-demo-data.js')], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'development', DATABASE_PATH: databasePath },
  })
  assert.equal(seed.status, 0, seed.stderr)
  const productionSeed = spawnSync(process.execPath, [path.join(serverDirectory, 'seed-demo-data.js')], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', DATABASE_PATH: databasePath },
  })
  assert.notEqual(productionSeed.status, 0)
  assert.match(productionSeed.stderr, /Demo data can only be seeded when NODE_ENV=development/)

  await assert.rejects(
    createTestApi(t, 'production-demo-accounts', {
      NODE_ENV: 'production',
      DATABASE_PATH: databasePath,
    }),
    /Remove the local demo accounts before starting in production/,
  )
  await assert.rejects(
    createTestApi(t, 'production-demo-seed-flag', {
      NODE_ENV: 'production',
      SEED_DEMO_DATA: '1',
    }),
    /Demo data seeding is forbidden in production/,
  )
})

test('Google OAuth configuration enables a CSRF-state-protected authorization redirect', async (t) => {
  const { request } = await createTestApi(t, 'google-oauth-provider', {
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    GOOGLE_REDIRECT_URI: 'http://localhost:5173/api/auth/google/callback',
  })
  const providers = await request('/auth/providers')
  assert.deepEqual(providers.data, {
    googleEnabled: true,
    passwordRecoveryEnabled: false,
    demoAccountsEnabled: false,
  })
  const start = await request('/auth/google?grade=Grade%2010&subjects=1', { redirect: 'manual' })
  assert.equal(start.status, 302)
  assert.match(start.location, /^https:\/\/accounts\.google\.com\//)
  assert.match(start.cookie, /^google_oauth_state=/)
  const invalidGrade = await request('/auth/google?grade=not-a-grade&subjects=1')
  assert.equal(invalidGrade.status, 400)
})

test('partial Google OAuth configuration fails startup', async (t) => {
  await assert.rejects(
    createTestApi(t, 'google-oauth-partial', { GOOGLE_CLIENT_ID: 'test-client-id' }),
    /Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI together/,
  )
})

test('password recovery is advertised only when Gmail credentials and frontend URL are configured', async (t) => {
  const { request } = await createTestApi(t, 'gmail-recovery-provider', {
    GOOGLE_AUTOMATION_CLIENT_ID: 'automation-client-id',
    GOOGLE_AUTOMATION_CLIENT_SECRET: 'automation-client-secret',
    GMAIL_REFRESH_TOKEN: 'test-gmail-refresh-token',
    GMAIL_SENDER: 'school@example.com',
    FRONTEND_URL: 'https://school.example',
  })
  const providers = await request('/auth/providers')
  assert.deepEqual(providers.data, {
    googleEnabled: false,
    passwordRecoveryEnabled: true,
    demoAccountsEnabled: false,
  })
})
