import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

// Allowlist build inputs. Never update an old archive in place or include a user's data directory.
const files = [
  'Dockerfile',
  '.dockerignore',
  'package.json',
  'package-lock.json',
  'index.html',
  'tsconfig.json',
  'vite.config.ts',
  'scripts/install-tinyasr.mjs',
  'scripts/install-qwen.mjs',
]
for (const root of ['src', 'server', 'public']) {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = join(entry.parentPath, entry.name)
    if (name.split(/[\\/]/).some((part) => part.startsWith('.'))) continue
    if (root === 'public' ? /\.(svg|webp|LICENSE\.txt)$/.test(name) : /\.(tsx?|css)$/.test(name)) files.push(name)
  }
}
mkdirSync('release', { recursive: true })
const archive = 'release/NextPin-BotHost.zip'
const staging = 'release/bothost-' + randomUUID() + '.zip'
execFileSync('zip', ['-q', '-X', staging, ...files.sort()])
execFileSync('unzip', ['-tq', staging])
renameSync(staging, archive)
console.log(archive)
