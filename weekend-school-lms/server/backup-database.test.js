import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { backupDatabase } from './backup-database.js'

test('database backup preserves a consistent SQLite snapshot with private permissions', async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-backup-'))
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }))

  const sourcePath = path.join(temporaryDirectory, 'source.db')
  const source = new Database(sourcePath)
  source.exec('CREATE TABLE learners (name TEXT NOT NULL); INSERT INTO learners VALUES (\'Kabelo\')')
  source.close()

  const backupPath = await backupDatabase({
    databasePath: sourcePath,
    backupDirectory: path.join(temporaryDirectory, 'backups'),
  })
  const backup = new Database(backupPath, { readonly: true })
  assert.deepEqual(backup.prepare('SELECT name FROM learners').all(), [{ name: 'Kabelo' }])
  backup.close()
  assert.equal((await stat(backupPath)).mode & 0o777, 0o600)
})
