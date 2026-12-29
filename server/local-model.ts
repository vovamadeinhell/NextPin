import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, openSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'

export type Completion = (prompt: string, grammar: string) => Promise<string>

// Both native inference and speech decoding have a short-lived memory peak.
// One shared lease, including requests made from the Mini App.
let owner: 'voice' | 'qwen' | undefined
export function currentModel() {
  return owner
}
export class ModelBusy extends Error {}
export class ModelTimeout extends Error {}
export class InvalidModelAnswer extends Error {}
export async function withModel<T>(model: NonNullable<typeof owner>, work: () => Promise<T>): Promise<T> {
  if (owner) throw new ModelBusy()
  owner = model
  try {
    return await work()
  } finally {
    owner = undefined
  }
}

// llama-completion expects a seekable file. Unlink it before writing anything.
// The question is never passed in argv, logged, or written to the mounted volume.
function input(prompt: string) {
  const dir = process.platform === 'linux' ? '/dev/shm' : tmpdir()
  const path = join(dir, 'nextpin-' + randomUUID())
  const fd = openSync(path, 'wx+', 0o600)
  try {
    unlinkSync(path)
    const bytes = Buffer.from(prompt)
    if (writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) throw Error('Short input')
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

export function qwenConfig(
  env: NodeJS.ProcessEnv,
  memory = process.constrainedMemory() || totalmem(),
): Completion | undefined {
  if (!env.QWEN_DIR || env.QWEN_ENABLED === '0' || memory < 850 * 1024 ** 2) return
  const directory = resolve(env.QWEN_DIR)
  const model = join(directory, 'qwen3-0.6b.gguf')
  const binary = join(directory, 'llama-completion')
  try {
    accessSync(binary, constants.X_OK)
    accessSync(model, constants.R_OK)
    if (!statSync(binary).isFile() || statSync(model).size !== 396705472) return
    if (process.platform === 'linux' && !existsSync('/dev/shm')) return
  } catch {
    return
  }
  return (prompt, grammar) =>
    new Promise<string>((done, fail) => {
      const fd = input(prompt)
      try {
        const child = spawn(
          binary,
          [
            '-m',
            model,
            '--device',
            'none',
            '-ngl',
            '0',
            '--fit',
            'off',
            // Read the quantized weights through the filesystem cache. A second,
            // repacked copy can push a cold start over the container's 1 GiB.
            '--load-mode',
            'mmap',
            '--no-repack',
            '-t',
            '2',
            '-c',
            '1024',
            // Keep the entire prompt in one logical batch. llama-completion
            // can stop at a chat delimiter on a batch boundary (e.g. token 128).
            // The smaller physical microbatch still bounds CPU working memory.
            '-b',
            '1024',
            '-ub',
            '128',
            '--no-conversation',
            '--no-warmup',
            '--no-display-prompt',
            '--no-escape',
            '--grammar',
            grammar,
            '--temp',
            '0',
            '-n',
            '36',
            '-f',
            '/dev/stdin',
          ],
          {
            env: { LD_LIBRARY_PATH: directory, OMP_NUM_THREADS: '2', LANG: 'C.UTF-8' },
            stdio: [fd, 'pipe', 'ignore'],
            timeout: 24_000,
            killSignal: 'SIGKILL',
          },
        )
        let output = ''
        let oversized = false
        child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
          if (output.length + chunk.length > 1024) {
            oversized = true
            child.kill('SIGKILL')
          } else output += chunk
        })
        child.once('error', () => fail(Error('Inference unavailable')))
        child.once('close', (code, signal) => {
          const result = output.replace(/\s*\[end of text\]\s*$/, '').trim()
          if (oversized) fail(new InvalidModelAnswer())
          else if (child.killed && signal === 'SIGKILL') fail(new ModelTimeout())
          else if (code !== 0) fail(Error('Inference failed'))
          else if (!result) fail(new InvalidModelAnswer())
          else done(result)
        })
      } finally {
        closeSync(fd)
      }
    })
}
