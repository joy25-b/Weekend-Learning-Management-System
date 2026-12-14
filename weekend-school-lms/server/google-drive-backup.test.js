import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import Database from 'better-sqlite3'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  decryptDatabaseBackup,
  encryptDatabaseBackup,
  uploadEncryptedDatabaseBackup,
} from './google-drive-backup.js'
import { backupDatabaseToGoogleDrive } from './backup-google-drive.js'
import { restoreDatabaseFromGoogleDrive } from './restore-google-drive-backup.js'

const key = randomBytes(32)
const env = {
  GOOGLE_AUTOMATION_CLIENT_ID: 'test-client-id',
  GOOGLE_AUTOMATION_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_DRIVE_REFRESH_TOKEN: 'test-drive-refresh-token',
  BACKUP_ENCRYPTION_KEY: key.toString('base64'),
}

test('encrypted backups authenticate their contents and upload only ciphertext', async () => {
  const plaintext = Buffer.from('database contents that must never be uploaded in clear text')
  const encrypted = encryptDatabaseBackup(plaintext, key)
  assert.deepEqual(decryptDatabaseBackup(encrypted, key), plaintext)
  const modified = Buffer.from(encrypted)
  modified[modified.length - 1] ^= 1
  assert.throws(() => decryptDatabaseBackup(modified, key), /Unsupported state|authentication/i)

  const calls = []
  const result = await uploadEncryptedDatabaseBackup({
    encryptedBytes: encrypted,
    fileName: 'weekend-school-test.db.enc',
    env,
    oauthClient: {
      setCredentials(credentials) {
        calls.push(credentials)
      },
      async getAccessToken() {
        return { token: 'test-drive-access-token' }
      },
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options })
      return {
        ok: true,
        async json() {
          return { id: 'drive-file-id-123', name: 'weekend-school-test.db.enc', size: encrypted.length }
        },
      }
    },
  })

  assert.equal(result.id, 'drive-file-id-123')
  assert.deepEqual(calls[0], { refresh_token: 'test-drive-refresh-token' })
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-drive-access-token')
  assert.equal(calls[1].options.body.includes(plaintext), false)
  assert.equal(calls[1].options.body.includes(encrypted), true)
  assert.match(calls[1].options.headers['Content-Type'], /^multipart\/related; boundary=/)
})

test('scheduled Drive backup takes a SQLite snapshot before encrypting and uploading', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-drive-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const databasePath = path.join(directory, 'source.db')
  const database = new Database(databasePath)
  database.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)')
  database.prepare('INSERT INTO users (email) VALUES (?)').run('backup@example.com')
  database.close()
  let uploaded

  const result = await backupDatabaseToGoogleDrive({
    databasePath,
    env,
    upload: async (request) => {
      uploaded = request
      return { id: 'drive-file-id-123', name: request.fileName, size: request.encryptedBytes.length }
    },
  })

  assert.equal(result.id, 'drive-file-id-123')
  assert.match(uploaded.fileName, /^weekend-school-.*\.db\.enc$/)
  const decryptedPath = path.join(directory, 'decrypted.db')
  await writeFile(decryptedPath, decryptDatabaseBackup(uploaded.encryptedBytes, key))
  const snapshot = new Database(decryptedPath, { readonly: true })
  assert.equal(snapshot.prepare('SELECT email FROM users').get().email, 'backup@example.com')
  snapshot.close()
})

test('restore validates the downloaded database and preserves the previous database', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-restore-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const databasePath = path.join(directory, 'weekend-school.db')
  const backupPath = path.join(directory, 'backup.db')

  const current = new Database(databasePath)
  current.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)')
  current.prepare('INSERT INTO users (email) VALUES (?)').run('current@example.com')
  current.close()

  const backup = new Database(backupPath)
  backup.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL
    );
    CREATE TABLE subjects (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE attendance (id INTEGER PRIMARY KEY, learner_id INTEGER NOT NULL);
  `)
  backup.prepare('INSERT INTO users (email, password_hash, role) VALUES (?, ?, ?)')
    .run('restored@example.com', 'test-hash', 'learner')
  backup.close()
  const encrypted = encryptDatabaseBackup(await readFile(backupPath), key)

  const result = await restoreDatabaseFromGoogleDrive({
    fileId: 'drive-file-id-123',
    databasePath,
    env,
    download: async ({ fileId }) => {
      assert.equal(fileId, 'drive-file-id-123')
      return encrypted
    },
  })

  assert.ok(result.previousBackupPath)
  const preserved = new Database(result.previousBackupPath, { readonly: true })
  assert.equal(preserved.prepare('SELECT email FROM users').get().email, 'current@example.com')
  preserved.close()
  const restored = new Database(databasePath, { readonly: true })
  assert.equal(restored.prepare('SELECT email FROM users').get().email, 'restored@example.com')
  restored.close()
  assert.equal((await stat(databasePath)).mode & 0o777, 0o600)
})
