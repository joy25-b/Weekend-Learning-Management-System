import Database from 'better-sqlite3'
import { chmod, mkdir, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const serverDirectory = path.dirname(fileURLToPath(import.meta.url))

export async function backupDatabase({
  databasePath = process.env.DATABASE_PATH || path.join(serverDirectory, 'weekend-school.db'),
  backupDirectory = process.env.BACKUP_DIRECTORY || path.join(serverDirectory, 'backups'),
} = {}) {
  const sourcePath = path.resolve(databasePath)
  const destinationDirectory = path.resolve(backupDirectory)
  const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
  const backupPath = path.join(destinationDirectory, `weekend-school-${timestamp}-${randomUUID()}.db`)
  const temporaryPath = `${backupPath}.partial`

  await mkdir(destinationDirectory, { recursive: true, mode: 0o700 })
  const database = new Database(sourcePath, { fileMustExist: true })
  try {
    await database.backup(temporaryPath)
    await chmod(temporaryPath, 0o600)
    await rename(temporaryPath, backupPath)
    return backupPath
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  } finally {
    database.close()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  backupDatabase()
    .then((backupPath) => console.log(`Database backup created: ${backupPath}`))
    .catch((error) => {
      console.error(`Database backup failed: ${error.message}`)
      process.exitCode = 1
    })
}
