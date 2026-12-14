import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import bcrypt from 'bcryptjs'
import Database from 'better-sqlite3'
import { createTestApi } from './test-helpers.js'

test('password reset is one-time and invalidates existing sessions', async (t) => {
  const { request, login, databasePath } = await createTestApi(t, 'password-reset')
  const email = 'reset.learner@example.com'
  const oldPassword = 'old-test-password-123'
  const newPassword = 'new-test-password-456'
  const resetToken = randomBytes(32).toString('base64url')
  const expiredToken = randomBytes(32).toString('base64url')
  const database = new Database(databasePath)
  const result = database.prepare(`
    INSERT INTO users (name, email, password_hash, role, grade)
    VALUES (?, ?, ?, 'learner', 'Grade 10')
  `).run('Reset Learner', email, bcrypt.hashSync(oldPassword, 4))
  const userId = result.lastInsertRowid
  const insertToken = database.prepare(`
    INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
    VALUES (?, ?, ?)
  `)
  insertToken.run(
    userId,
    createHash('sha256').update(resetToken).digest('hex'),
    Date.now() + 60 * 60 * 1000,
  )
  insertToken.run(
    userId,
    createHash('sha256').update(expiredToken).digest('hex'),
    Date.now() - 1,
  )
  database.close()

  const oldSession = await login(email, oldPassword)
  const completed = await request('/auth/password-reset/confirm', {
    method: 'POST',
    body: { token: resetToken, password: newPassword },
  })
  assert.equal(completed.status, 200)
  assert.equal((await request('/auth/me', { cookie: oldSession })).status, 401)
  assert.equal((await request('/auth/password-reset/confirm', {
    method: 'POST',
    body: { token: resetToken, password: newPassword },
  })).status, 400)
  assert.equal((await request('/auth/password-reset/confirm', {
    method: 'POST',
    body: { token: expiredToken, password: newPassword },
  })).status, 400)

  const newSession = await login(email, newPassword)
  assert.equal((await request('/auth/me', { cookie: newSession })).status, 200)
})

test('password reset requests clearly report when Gmail recovery is not configured', async (t) => {
  const { request } = await createTestApi(t, 'password-reset-disabled')
  const response = await request('/auth/password-reset/request', {
    method: 'POST',
    body: { email: 'learner@example.com' },
  })
  assert.equal(response.status, 503)
  assert.equal(response.data.error, 'Password recovery is not available')
})
