import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))

export async function createTestApi(testContext, prefix, environment = {}) {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), `weekend-school-${prefix}-`))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))

  const server = spawn(process.execPath, [path.join(serverDirectory, 'server.js')], {
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      JWT_SECRET: randomBytes(48).toString('base64url'),
      DATABASE_PATH: path.join(temporaryDirectory, 'test.db'),
      UPLOADS_DIRECTORY: path.join(temporaryDirectory, 'uploads'),
      ...(environment.NODE_ENV === 'production' ? {} : { SEED_DEMO_DATA: '1' }),
      ...environment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let serverOutput = ''
  server.stdout.on('data', (chunk) => { serverOutput += chunk })
  server.stderr.on('data', (chunk) => { serverOutput += chunk })

  testContext.after(async () => {
    if (server.exitCode === null) {
      const exited = once(server, 'exit')
      server.kill('SIGTERM')
      await exited
    }
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  const baseUrl = `http://127.0.0.1:${port}/api`
  let ready = false
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (server.exitCode !== null) break
    try {
      if ((await fetch(`${baseUrl}/catalog`)).ok) {
        ready = true
        break
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  assert.ok(ready, `API server failed to start: ${serverOutput}`)

  async function request(route, { cookie, method = 'GET', body, redirect = 'follow' } = {}) {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      redirect,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const responseText = await response.text()
    let data
    try {
      if (response.status >= 300 && response.status < 400) {
        data = null
      } else {
        data = JSON.parse(responseText)
      }
    } catch {
      throw new Error(`Expected JSON from ${route} (${response.status}): ${responseText.slice(0, 160)}`)
    }
    return {
      status: response.status,
      data,
      cookie: response.headers.get('set-cookie')?.split(';')[0],
      requestId: response.headers.get('x-request-id'),
      location: response.headers.get('location'),
    }
  }

  async function login(email, password) {
    const response = await request('/auth/login', {
      method: 'POST',
      body: { email, password },
    })
    assert.equal(response.status, 200, JSON.stringify(response.data))
    return response.cookie
  }

  return {
    request,
    login,
    baseUrl,
    databasePath: path.join(temporaryDirectory, 'test.db'),
  }
}
