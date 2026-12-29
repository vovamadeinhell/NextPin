// Docker only. The mounted volume replaces the directory prepared at build time.
// Do not load the application or third-party modules until privileges are dropped.
import { accessSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, openSync } from 'node:fs'

const dir = '/app/data'
const database = dir + '/nextpin.sqlite'
const files = [database, database + '-wal', database + '-shm', database + '-journal']
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, O_DIRECTORY, R_OK, W_OK, X_OK } = constants

function prepare(path: string, directory: boolean, root: boolean) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info && !directory) return
  if (!info || !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1))
    throw Error('Unexpected SQLite storage path')

  if (!root) return

  // Work on the inspected inode, never a symlink or an arbitrary path from the environment.
  const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | (directory ? O_DIRECTORY : 0))
  try {
    const current = fstatSync(fd)
    if (current.ino !== info.ino || current.dev !== info.dev || (!directory && current.nlink !== 1))
      throw Error('SQLite storage changed during startup')
    const mode = directory ? 0o700 : 0o600
    if (current.uid !== 1000 || current.gid !== 1000) fchownSync(fd, 1000, 1000)
    if ((current.mode & 0o7777) !== mode) fchmodSync(fd, mode)
  } finally {
    closeSync(fd)
  }
}

try {
  process.umask(0o077)
  const root = process.getuid!() === 0
  if (process.env.DATABASE_PATH === database) {
    if (!lstatSync('/app').isDirectory()) throw Error('Unexpected mount')
    prepare(dir, true, root)
    for (const path of files) prepare(path, false, root)
  }
  if (root) {
    process.setgroups!([])
    process.setgid!('node')
    process.setuid!('node')
  }
  if (process.getuid!() === 0) throw Error('Cannot drop root privileges')
  if (process.env.DATABASE_PATH === database) {
    accessSync(dir, R_OK | W_OK | X_OK)
    for (const path of files) {
      if (lstatSync(path, { throwIfNoEntry: false })) accessSync(path, R_OK | W_OK)
    }
  }
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code ?? 'INVALID_STORAGE'
  console.error(`NextPin · SQLite (${code}). Проверьте права записи на /app/data и файлы nextpin.sqlite.`)
  process.exit(1)
}

const { register } = await import('tsx/esm/api')
register()
await import('./index.ts')
