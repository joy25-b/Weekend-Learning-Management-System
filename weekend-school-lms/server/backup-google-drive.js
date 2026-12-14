import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupDatabase } from './backup-database.js'
import {
  encryptDatabaseBackup,
  getBackupEncryptionKey,
  isGoogleDriveBackupConfigured,
  uploadEncryptedDatabaseBackup,
} from './google-drive-backup.js'

export async function backupDatabaseToGoogleDrive({
  databasePath,
  env = process.env,
  upload = uploadEncryptedDatabaseBackup,
} = {}) {
  if (!isGoogleDriveBackupConfigured(env)) {
    throw new Error('Google Drive backup configuration is incomplete')
  }
  const key = getBackupEncryptionKey(env.BACKUP_ENCRYPTION_KEY)
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'weekend-school-drive-backup-'))
  try {
    const snapshotPath = await backupDatabase({
      databasePath: databasePath || env.DATABASE_PATH,
      backupDirectory: temporaryDirectory,
    })
    const snapshot = await readFile(snapshotPath)
    const encryptedBytes = encryptDatabaseBackup(snapshot, key)
    const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
    return await upload({
      encryptedBytes,
      fileName: `weekend-school-${timestamp}.db.enc`,
      env,
    })
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  backupDatabaseToGoogleDrive()
    .then(({ id, name, size }) => {
      console.log(`Encrypted Google Drive backup uploaded: ${name} (${size} bytes, file ID ${id})`)
    })
    .catch((error) => {
      console.error(`Google Drive backup failed: ${error.message}`)
      process.exitCode = 1
    })
}
