import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'

const build = 'b12359'
const release = 'https://github.com/ggml-org/llama.cpp/releases/download/' + build
const runtimes = {
  arm64: 'dc7aa17a67884619b7223870aca9fd6addbc01717713b04a714add1c31137359',
  x64: '0bc1f091e8916102b6d8f2cf944233a620e90a0f856c72d0ce41150c65c2e72e',
}
const weights =
  'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf'
const license = 'https://huggingface.co/Qwen/Qwen3-0.6B/resolve/c1899de289a04d12100db370d81485cdf75e47ca/LICENSE'
const attribution = [
  '# NextPin local inference',
  '[Qwen3-0.6B](https://huggingface.co/Qwen/Qwen3-0.6B) by Qwen Team, [Apache 2.0](LICENSE.qwen).',
  '[GGUF quantization Q4_K_M](' + weights + ') by Unsloth, distributed unchanged.',
  '[llama.cpp ' +
    build +
    '](https://github.com/ggml-org/llama.cpp/releases/tag/' +
    build +
    ') by the ggml authors, [MIT](LICENSE).',
  '',
].join('\n\n')

async function download(url, path, digest, limit) {
  const response = await fetch(url, {
    headers: { 'Accept-Encoding': 'identity' },
    signal: AbortSignal.timeout(480_000),
  })
  if (!response.ok || !response.body) throw Error('Download failed (HTTP ' + response.status + ')')
  const hash = createHash('sha256')
  async function* checked() {
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > limit) throw Error('Download too large')
      hash.update(chunk)
      yield chunk
    }
  }
  await pipeline(checked(), createWriteStream(path, { flags: 'wx', mode: 0o644 }))
  if (hash.digest('hex') !== digest) throw Error('SHA-256 mismatch for ' + path)
}

async function installRuntime(stage, dir) {
  const digest = runtimes[process.arch]
  if (process.platform !== 'linux' || !digest) throw Error('llama.cpp requires Linux arm64 or x64')
  const archive = join(stage, 'llama.tar.gz')
  await download(release + '/llama-' + build + '-bin-ubuntu-' + process.arch + '.tar.gz', archive, digest, 25_000_000)
  // Retain CPU backends for runtime instruction-set selection on the host.
  const prefix = 'llama-' + build + '/'
  const files =
    /^(LICENSE|llama-completion|libllama-completion-impl\.so|libggml-cpu-[\w.-]+\.so|lib(?:llama|llama-common|ggml|ggml-base)\.so\.1(?:\.0\.0)?)$/
  const members = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' })
    .split('\n')
    .filter((name) => name.startsWith(prefix) && files.test(name.slice(prefix.length)))
  if (!members.some((name) => name.includes('/libggml-cpu-'))) throw Error('Missing llama.cpp CPU backend')
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '--no-same-owner', '-C', dir, ...members])
  execFileSync(join(dir, 'llama-completion'), ['--version'], {
    env: { LD_LIBRARY_PATH: dir },
    timeout: 15_000,
    stdio: 'inherit',
  })
}

const destination = resolve(process.argv[2] || 'output/qwen')
await mkdir(dirname(destination), { recursive: true })
const stage = await mkdtemp(join(dirname(destination), '.qwen-'))
const ready = join(stage, 'ready')
try {
  await mkdir(ready, { mode: 0o755 })
  await installRuntime(stage, ready)
  await download(
    license,
    join(ready, 'LICENSE.qwen'),
    '832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e',
    16_384,
  )
  await download(
    weights,
    join(ready, 'qwen3-0.6b.gguf'),
    'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a',
    396_705_472,
  )
  await writeFile(join(ready, 'ATTRIBUTION.md'), attribution)
  await rename(ready, destination)
  console.log('Qwen3-0.6B Q4_K_M and llama.cpp ' + build + ' verified')
} catch (error) {
  console.error('Qwen installation failed:', error.message)
  process.exitCode = 1
} finally {
  await rm(stage, { recursive: true, force: true })
}
