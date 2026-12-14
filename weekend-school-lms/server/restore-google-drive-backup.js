import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decryptDatabaseBackup,
  downloadEncryptedDatabaseBackup,
  getBackupEncryptionKey,
} from './google-drive-backup.js'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))

export async function restoreDatabaseFromGoogleDrive({
  fileId,
  databasePath = process.env.DATABASE_PATH || path.join(serverDirectory, 'weekend-school.db'),
  env = process.env,
  download = downloadEncryptedDatabaseBackup,
} = {}) {
  const destinationPath = path.resolve(databasePath)
  const destinationDirectory = path.dirname(destinationPath)
  const key = getBackupEncryptionKey(env.BACKUP_ENCRYPTION_KEY)
  await mkdir(destinationDirectory, { recursive: true, mode: 0o700 })
  const encryptedBytes = await download({ fileId, env })
  const databaseBytes = decryptDatabaseBackup(encryptedBytes, key)
  const temporaryPath = `${destinationPath}.${randomUUID()}.restore-partial`
  const previousBackupPath = `${destinationPath}.pre-restore-${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${randomUUID()}`

  try {
    await writeFile(temporaryPath, databaseBytes, { flag: 'wx', mode: 0o600 })
    await chmod(temporaryPath, 0o600)
    const restoredDatabase = new Database(temporaryPath, { readonly: true, fileMustExist: true })
    try {
      const integrity = restoredDatabase.pragma('integrity_check', { simple: true })
      const requiredTables = ['users', 'subjects', 'attendance']
      const tables = new Set(restoredDatabase.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      ).all().map(({ name }) => name))
      const userColumns = new Set(restoredDatabase.pragma('table_info(users)').map(({ name }) => name))
      const hasRequiredUserColumns = ['id', 'email', 'password_hash', 'role']
        .every((column) => userColumns.has(column))
      if (integrity !== 'ok' || !requiredTables.every((table) => tables.has(table)) || !hasRequiredUserColumns) {
        throw new Error('Downloaded file is not a valid Weekend School database')
      }
    } finally {
      restoredDatabase.close()
    }

    const oldFiles = [destinationPath, `${destinationPath}-wal`, `${destinationPath}-shm`]
    const movedFiles = []
    try {
      for (const oldPath of oldFiles) {
        if (!existsSync(oldPath)) continue
        const backupPath = oldPath === destinationPath
          ? previousBackupPath
          : `${previousBackupPath}${oldPath.slice(destinationPath.length)}`
        await rename(oldPath, backupPath)
        movedFiles.push({ oldPath, backupPath })
      }
      await rename(temporaryPath, destinationPath)
    } catch (error) {
      for (const { oldPath, backupPath } of movedFiles.reverse()) {
        await rename(backupPath, oldPath)
      }
      throw error
    }
    return {
      databasePath: destinationPath,
      previousBackupPath: movedFiles.find(({ oldPath }) => oldPath === destinationPath)?.backupPath || null,
    }
  } finally {
    await rm(temporaryPath, { force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fileId = process.argv[2]
  if (!fileId) {
    console.error('Usage: npm run restore:drive -- <GOOGLE_DRIVE_BACKUP_FILE_ID>')
    process.exitCode = 1
  } else {
    restoreDatabaseFromGoogleDrive({ fileId })
      .then(({ databasePath, previousBackupPath }) => {
        console.log(`Google Drive backup restored to ${databasePath}`)
        if (previousBackupPath) console.log(`Previous database preserved at ${previousBackupPath}`)
      })
      .catch((error) => {
        console.error(`Google Drive restore failed: ${error.message}`)
        process.exitCode = 1
      })
  }
}
