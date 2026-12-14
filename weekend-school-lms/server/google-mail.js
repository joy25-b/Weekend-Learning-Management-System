import { OAuth2Client } from 'google-auth-library'

const emailPattern = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/

export function isGmailConfigured(env = process.env) {
  return Boolean(env.GOOGLE_AUTOMATION_CLIENT_ID
    && env.GOOGLE_AUTOMATION_CLIENT_SECRET
    && env.GMAIL_REFRESH_TOKEN
    && env.GMAIL_SENDER
    && env.FRONTEND_URL)
}

export async function sendPasswordResetEmail({
  to,
  token,
  env = process.env,
  oauthClient,
  fetchImpl = globalThis.fetch,
}) {
  if (!isGmailConfigured(env)) throw new Error('Gmail password-recovery configuration is incomplete')
  if (!emailPattern.test(to) || !emailPattern.test(env.GMAIL_SENDER)) {
    throw new Error('Gmail sender or recipient address is invalid')
  }

  const client = oauthClient || new OAuth2Client(
    env.GOOGLE_AUTOMATION_CLIENT_ID,
    env.GOOGLE_AUTOMATION_CLIENT_SECRET,
  )
  client.setCredentials({ refresh_token: env.GMAIL_REFRESH_TOKEN })
  const { token: accessToken } = await client.getAccessToken()
  if (!accessToken) throw new Error('Gmail authorization did not return an access token')

  const resetUrl = new URL('/', env.FRONTEND_URL)
  resetUrl.hash = new URLSearchParams({ reset: token }).toString()
  const message = [
    `From: Weekend School <${env.GMAIL_SENDER}>`,
    `To: ${to}`,
    'Subject: Reset your Weekend School password',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    `Use this one-time link to reset your password: ${resetUrl}`,
    'The link expires in one hour. If you did not request this, you can ignore this email.',
  ].join('\r\n')
  const response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: Buffer.from(message).toString('base64url') }),
  })
  if (!response.ok) throw new Error(`Gmail API rejected the message (HTTP ${response.status})`)
}
