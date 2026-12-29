import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'

// One voice note per process. The only host function available to the WASM is a clock.
const directory = process.env.TINYASR_DIR || 'output/tinyasr'
const maxPcmBytes = 30 * 16_000 * 2
const chunkSamples = 5 * 16_000

// C ABI from dkaraush/tinyasr, include/tinyasr.h and web/wasm/src/lib.rs.
type TinyAsr = {
  memory: WebAssembly.Memory
  tinyasr_alloc(size: number): number
  tinyasr_dealloc(pointer: number, size: number): void
  tinyasr_load(model: number, length: number, vad: number, vadLength: number, error: number, capacity: number): number
  tinyasr_file_new(model: number, language: number, beam: number, error: number, capacity: number): number
  tinyasr_file_push(file: number, pcm: number, samples: number): void
  tinyasr_file_next(file: number): number
  tinyasr_file_finish(file: number): void
  tinyasr_file_free(file: number): void
  tinyasr_free(model: number): void
}

async function readAudio() {
  const ogg = process.argv.includes('--ogg')
  const limit = ogg ? 2 * 1024 * 1024 : maxPcmBytes
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > limit) throw Error('Audio too large')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks, length)
  const pcm = ogg ? await (await import('./voice-ogg.ts')).decodeOgg(bytes) : bytes
  if (!pcm.length || pcm.length > maxPcmBytes || pcm.length % 2) throw Error('Invalid PCM')
  return pcm
}

// Read directly into linear memory to avoid another full model copy on the host.
function resource(asr: TinyAsr, name: string) {
  const fd = openSync(join(directory, name), 'r')
  try {
    const size = fstatSync(fd).size
    if (!size || size > 40 * 1024 * 1024) throw Error('Invalid resource')
    const pointer = asr.tinyasr_alloc(size)
    if (!pointer) throw Error('Allocation failed')
    const buffer = new Uint8Array(asr.memory.buffer, pointer, size)
    for (let pos = 0; pos < size;) {
      const n = readSync(fd, buffer, pos, size - pos, pos)
      if (!n) throw Error('Incomplete resource')
      pos += n
    }
    return [pointer, size] as const
  } finally {
    closeSync(fd)
  }
}

function transcribe(pcm: Buffer) {
  const wasm = new WebAssembly.Module(readFileSync(join(directory, 'tinyasr.wasm')))
  const asr = new WebAssembly.Instance(wasm, { env: { now: () => performance.now() / 1000 } }).exports as TinyAsr
  const speech = resource(asr, 'en-ru-uk.tzf')
  const vad = resource(asr, 'silero_vad.onnx')
  const model = asr.tinyasr_load(...speech, ...vad, 0, 0)
  asr.tinyasr_dealloc(...speech)
  asr.tinyasr_dealloc(...vad)
  if (!model) throw Error('Model load failed')
  const lang = asr.tinyasr_alloc(3)
  if (!lang) throw Error('Allocation failed')
  Buffer.from(asr.memory.buffer, lang, 3).write('ru\0')
  const file = asr.tinyasr_file_new(model, lang, 1, 0, 0)
  asr.tinyasr_dealloc(lang, 3)
  if (!file) throw Error('Recognition failed')

  let text = ''
  function drain() {
    // tinyasr owns each NUL-terminated JSON result until the next call.
    for (let p = asr.tinyasr_file_next(file); p; p = asr.tinyasr_file_next(file)) {
      const bytes = Buffer.from(asr.memory.buffer, p)
      const end = bytes.indexOf(0)
      if (end < 0) throw Error('Invalid result')
      const words = JSON.parse(bytes.toString('utf8', 0, end))
      if (!Array.isArray(words)) throw Error('Invalid result')
      for (const word of words) {
        if (typeof word.text !== 'string') throw Error('Invalid word')
        text += (text && !word.join ? ' ' : '') + word.text
      }
    }
  }

  const audio = asr.tinyasr_alloc(chunkSamples * 4)
  if (!audio) throw Error('Allocation failed')
  // Give Silero six silent frames (192 ms) before speech. Voice notes can
  // start on the first syllable, otherwise the first exercise name may be lost.
  const leadIn = 6 * 512
  new Float32Array(asr.memory.buffer, audio, leadIn).fill(0)
  asr.tinyasr_file_push(file, audio, leadIn)
  for (let offset = 0; offset < pcm.length; offset += chunkSamples * 2) {
    const count = Math.min(chunkSamples, (pcm.length - offset) / 2)
    // WASM calls may grow memory and detach previously constructed views.
    const samples = new Float32Array(asr.memory.buffer, audio, count)
    for (let i = 0; i < count; i++) samples[i] = pcm.readInt16LE(offset + i * 2) / 32768
    asr.tinyasr_file_push(file, audio, count)
    drain()
  }
  asr.tinyasr_file_finish(file)
  drain()
  asr.tinyasr_dealloc(audio, chunkSamples * 4)
  asr.tinyasr_file_free(file)
  asr.tinyasr_free(model)
  return text.trim()
}

try {
  process.stdout.write(transcribe(await readAudio()))
} catch {
  // Never include decoded speech, audio or model data in process logs.
  process.exitCode = 1
}
