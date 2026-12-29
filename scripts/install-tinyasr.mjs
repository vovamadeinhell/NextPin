import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

const revision = '39021c5372df3d311c9968583c60331e03ab097b'
const tinyasr = 'dkaraush/tinyasr/' + revision
const silero = 'snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4'
// SHA-256 of the original files, before extracting the two models.
const assets = [
  [tinyasr + '/web/tinyasr.wasm', 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7'],
  [tinyasr + '/models/en-ru-uk.tzf.gz', '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53'],
  [tinyasr + '/models/silero_vad.onnx.gz', '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'],
  [tinyasr + '/LICENSE', '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986'],
  [silero + '/LICENSE', '2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b', 'LICENSE.silero-vad'],
]
const attribution = `# tinyasr

[tinyasr](https://github.com/dkaraush/tinyasr/tree/${revision}) by dkaraush.
The single-threaded SIMD WebAssembly build and the English/Russian/Ukrainian
recognition model are provided under [GPL-3.0-or-later](LICENSE).
[Source archive](https://github.com/dkaraush/tinyasr/archive/${revision}.tar.gz).

The upstream project credits [YODAS v3](https://huggingface.co/datasets/espnet/yodas3)
by ESPnet, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), for training data.
See the dataset card for individual source credits.

[Silero VAD](https://github.com/snakers4/silero-vad) by Silero Team is used for
voice activity detection under the [MIT License](LICENSE.silero-vad).
The model files are unpacked without modification.
`

const destination = resolve(process.argv[2] ?? 'output/tinyasr')
await mkdir(destination, { recursive: true })
const staging = await mkdtemp(join(destination, '.install-'))
try {
  const ready = []
  for (const [path, sha256, name = basename(path, '.gz')] of assets) {
    const response = await fetch('https://raw.githubusercontent.com/' + path, {
      headers: { 'Accept-Encoding': 'identity' },
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok || !response.body) throw new Error(`Download failed for ${path} (HTTP ${response.status})`)
    const compressed = path.endsWith('.gz')
    const output = join(staging, name)
    const download = compressed ? output + '.gz' : output
    const hash = createHash('sha256')
    const stream = Readable.fromWeb(response.body)
    stream.on('data', (chunk) => hash.update(chunk))
    await pipeline(stream, createWriteStream(download))
    if (hash.digest('hex') !== sha256) throw new Error('SHA-256 mismatch for ' + path)
    if (compressed) await pipeline(createReadStream(download), createGunzip(), createWriteStream(output))
    ready.push(name)
  }
  await writeFile(join(staging, 'ATTRIBUTION.md'), attribution)
  for (const name of [...ready, 'ATTRIBUTION.md']) await rename(join(staging, name), join(destination, name))
} finally {
  await rm(staging, { recursive: true, force: true })
}
