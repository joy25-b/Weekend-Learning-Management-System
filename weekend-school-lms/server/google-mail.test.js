import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sendPasswordResetEmail } from './google-mail.js'

test('Gmail sender uses the authorized account and keeps reset token in the URL fragment', async () => {
  const calls = []
  const oauthClient = {
    setCredentials(credentials) {
      calls.push({ credentials })
    },
    async getAccessToken() {
      return { token: 'test-access-token' }
    },
  }
  await sendPasswordResetEmail({
    to: 'learner@example.com',
    token: 'one-time-reset-token',
    env: {
      GOOGLE_AUTOMATION_CLIENT_ID: 'test-client-id',
      GOOGLE_AUTOMATION_CLIENT_SECRET: 'test-client-secret',
      GMAIL_REFRESH_TOKEN: 'test-refresh-token',
      GMAIL_SENDER: 'school@example.com',
      FRONTEND_URL: 'https://school.example',
    },
    oauthClient,
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, status: 200 }
    },
  })

  assert.deepEqual(calls[0], { credentials: { refresh_token: 'test-refresh-token' } })
  assert.equal(calls[1].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-access-token')
  const encoded = JSON.parse(calls[1].options.body).raw
  const message = Buffer.from(encoded, 'base64url').toString()
  assert.match(message, /To: learner@example\.com/)
  assert.match(message, /#reset=one-time-reset-token/)
  assert.doesNotMatch(message, /\?reset=/)
})

test('Gmail sender fails explicitly when provider credentials are incomplete', async () => {
  await assert.rejects(
    sendPasswordResetEmail({ to: 'learner@example.com', token: 'token', env: {} }),
    /configuration is incomplete/,
  )
})
