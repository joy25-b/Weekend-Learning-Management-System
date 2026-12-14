import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'

const formatMarker = Buffer.from('WSDBENC1')
const encryptionOverhead = 12 + 16

export function isGoogleDriveBackupConfigured(env = process.env) {
  return Boolean(env.GOOGLE_AUTOMATION_CLIENT_ID
    && env.GOOGLE_AUTOMATION_CLIENT_SECRET
    && env.GOOGLE_DRIVE_REFRESH_TOKEN
    && env.BACKUP_ENCRYPTION_KEY)
}

export function getBackupEncryptionKey(value = process.env.BACKUP_ENCRYPTION_KEY) {
  if (!value) throw new Error('BACKUP_ENCRYPTION_KEY must be configured')
  const key = Buffer.from(value, 'base64')
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key')
  }
  return key
}

export function encryptDatabaseBackup(databaseBytes, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(databaseBytes), cipher.final()])
  return Buffer.concat([formatMarker, iv, cipher.getAuthTag(), ciphertext])
}

export function decryptDatabaseBackup(encryptedBytes, key) {
  if (!encryptedBytes.subarray(0, formatMarker.length).equals(formatMarker)
    || encryptedBytes.length <= formatMarker.length + encryptionOverhead) {
    throw new Error('Drive backup file has an invalid or unsupported format')
  }
  const ivStart = formatMarker.length
  const tagStart = ivStart + 12
  const ciphertextStart = tagStart + 16
  const decipher = createDecipheriv('aes-256-gcm', key, encryptedBytes.subarray(ivStart, tagStart))
  decipher.setAuthTag(encryptedBytes.subarray(tagStart, ciphertextStart))
  return Buffer.concat([
    decipher.update(encryptedBytes.subarray(ciphertextStart)),
    decipher.final(),
  ])
}

export async function uploadEncryptedDatabaseBackup({
  encryptedBytes,
  fileName,
  env = process.env,
  oauthClient,
  fetchImpl = globalThis.fetch,
}) {
  if (!isGoogleDriveBackupConfigured(env)) {
    throw new Error('Google Drive backup configuration is incomplete')
  }
  const client = oauthClient || new OAuth2Client(
    env.GOOGLE_AUTOMATION_CLIENT_ID,
    env.GOOGLE_AUTOMATION_CLIENT_SECRET,
  )
  client.setCredentials({ refresh_token: env.GOOGLE_DRIVE_REFRESH_TOKEN })
  const { token } = await client.getAccessToken()
  if (!token) throw new Error('Google Drive authorization did not return an access token')

  const boundary = `weekend-school-${randomBytes(18).toString('hex')}`
  const metadata = JSON.stringify({
    name: fileName,
    mimeType: 'application/octet-stream',
    description: 'AES-256-GCM encrypted Weekend School SQLite backup',
  })
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
    encryptedBytes,
    Buffer.from(`\r\n--${boundary}--`),
  ])
  const response = await fetchImpl(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,createdTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  )
  if (!response.ok) throw new Error(`Google Drive rejected the backup (HTTP ${response.status})`)
  const result = await response.json()
  if (!result.id) throw new Error('Google Drive did not return a backup file ID')
  return result
}

export async function downloadEncryptedDatabaseBackup({
  fileId,
  env = process.env,
  oauthClient,
  fetchImpl = globalThis.fetch,
  maxBytes = 512 * 1024 * 1024,
}) {
  if (!isGoogleDriveBackupConfigured(env)) {
    throw new Error('Google Drive backup configuration is incomplete')
  }
  if (typeof fileId !== 'string' || !/^[a-zA-Z0-9_-]{10,200}$/.test(fileId)) {
    throw new Error('A valid Google Drive backup file ID is required')
  }
  const client = oauthClient || new OAuth2Client(
    env.GOOGLE_AUTOMATION_CLIENT_ID,
    env.GOOGLE_AUTOMATION_CLIENT_SECRET,
  )
  client.setCredentials({ refresh_token: env.GOOGLE_DRIVE_REFRESH_TOKEN })
  const { token } = await client.getAccessToken()
  if (!token) throw new Error('Google Drive authorization did not return an access token')

  const response = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (!response.ok) throw new Error(`Google Drive backup download failed (HTTP ${response.status})`)
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('Google Drive backup exceeds the configured restore size limit')
  }
  const encryptedBytes = Buffer.from(await response.arrayBuffer())
  if (encryptedBytes.length > maxBytes) {
    throw new Error('Google Drive backup exceeds the configured restore size limit')
  }
  return encryptedBytes
}
