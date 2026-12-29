import { OggOpusDecoder } from 'ogg-opus-decoder'

// Use only Ogg Opus voice notes. Check framing, a single logical stream,
// channel count and sample budget before handing the data to the decoder.
function checkStream(data: Buffer) {
  if (
    data.length > 2 * 1024 * 1024 ||
    data.length < 47 ||
    data[26] !== 1 ||
    data[27] !== 19 ||
    data.toString('latin1', 28, 36) !== 'OpusHead' ||
    data[37] < 1 ||
    data[37] > 2 ||
    data[46] !== 0
  )
    throw Error('Invalid Opus header')
  const serial = data.readUInt32LE(14)
  const maxPosition = BigInt(30 * 48000 + data.readUInt16LE(38))
  let pos = 0,
    packets = 0,
    page = 0
  while (pos + 27 <= data.length) {
    if (
      data.toString('latin1', pos, pos + 4) !== 'OggS' ||
      data[pos + 4] !== 0 ||
      data.readUInt32LE(pos + 14) !== serial ||
      data.readUInt32LE(pos + 18) !== page++
    )
      throw Error('Invalid Ogg stream')
    const flags = data[pos + 5]
    const count = data[pos + 26]
    const granule = data.readBigInt64LE(pos + 6)
    if (granule > maxPosition || pos + 27 + count > data.length) throw Error('Invalid Ogg duration or size')
    pos += 27
    let size = 0
    for (let i = 0; i < count; i++) {
      const length = data[pos++]
      size += length
      if (length < 255 && ++packets > 12004) throw Error('Too many packets')
    }
    pos += size
    if (flags & 4) {
      if (pos !== data.length || granule <= 0) throw Error('Invalid Ogg end')
      return
    }
  }
  throw Error('Incomplete voice note')
}

export async function decodeOgg(data: Buffer): Promise<Buffer> {
  checkStream(data)
  // The pinned decoder supports a native Opus output rate even though the
  // declaration currently describes only the 48 kHz default.
  const options = { sampleRate: 16000, forceStereo: false }
  const decoder = new OggOpusDecoder(options)
  try {
    await decoder.ready
    const audio = await decoder.decodeFile(data)
    const channels = audio.channelData
    const length = channels[0]?.length
    if (
      audio.errors.length ||
      Number(audio.sampleRate) !== 16000 ||
      !length ||
      length > 30 * 16000 ||
      channels.length > 2 ||
      channels.some((c) => c.length !== length)
    )
      throw Error('Invalid audio')
    const pcm = Buffer.alloc(length * 2)
    for (let i = 0; i < length; i++) {
      const x = channels.length === 1 ? channels[0][i] : (channels[0][i] + channels[1][i]) / 2
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x * 32768))), i * 2)
    }
    return pcm
  } finally {
    decoder.free()
  }
}
