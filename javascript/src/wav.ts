import type { Region, Result } from './contracts.js'
import { invalid, ReSingError } from './errors.js'

export const RATE = 48000
export const FRAME_BYTES = 4
const maxFrames = 480 * RATE
export type Wav = { blob: Blob; frames: number; offset: number }

export function frame(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) throw invalid('音频时间无效')
  const value = sec * RATE,
    low = Math.floor(value)
  return value - low === 0.5 && low % 2 === 0 ? low : Math.round(value)
}

const tag = (d: DataView, p: number) =>
  String.fromCharCode(d.getUint8(p), d.getUint8(p + 1), d.getUint8(p + 2), d.getUint8(p + 3))
const invalidWav = () =>
  new ReSingError('invalid_wav', 'validation', '需要有效的 48 kHz 双声道 PCM16 WAV')

/** Accept RIFF metadata chunks and odd-byte padding. PCM offsets are not assumed to be 44. */
export async function readWav(blob: Blob): Promise<Wav> {
  if (blob.size < 44 || blob.size > 200 * 1024 ** 2) throw invalidWav()
  const header = new DataView(await blob.slice(0, 12).arrayBuffer())
  if (
    tag(header, 0) !== 'RIFF' ||
    tag(header, 8) !== 'WAVE' ||
    header.getUint32(4, true) + 8 !== blob.size
  )
    throw invalidWav()
  let ok = false,
    pcm: Wav | undefined,
    pos = 12,
    count = 0
  while (pos < blob.size) {
    if (pos + 8 > blob.size || ++count > 2048) throw invalidWav()
    const h = new DataView(await blob.slice(pos, pos + 48).arrayBuffer())
    const kind = tag(h, 0),
      len = h.getUint32(4, true),
      offset = pos + 8
    if (offset + len > blob.size) throw invalidWav()
    if (kind === 'fmt ') {
      if (ok || len < 16) throw invalidWav()
      const u16 = (i: number) => h.getUint16(i + 8, true)
      if (len !== 16 && (len < 18 || u16(16) !== len - 18)) throw invalidWav()
      const fmt = u16(0)
      const pcmEx =
        fmt === 65534 &&
        len >= 40 &&
        u16(16) >= 22 &&
        u16(18) === 16 &&
        [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113].every(
          (v, i) => h.getUint8(32 + i) === v,
        )
      if (
        (fmt !== 1 && !pcmEx) ||
        u16(2) !== 2 ||
        h.getUint32(12, true) !== RATE ||
        h.getUint32(16, true) !== RATE * FRAME_BYTES ||
        u16(12) !== FRAME_BYTES ||
        u16(14) !== 16
      )
        throw invalidWav()
      ok = true
    }
    if (kind === 'data') {
      const frames = len / FRAME_BYTES
      if (!ok || pcm || !Number.isInteger(frames) || !frames || frames > maxFrames + 1)
        throw invalidWav()
      pcm = { blob, frames, offset }
    }
    pos = offset + len + (len % 2)
  }
  if (!pcm || pos !== blob.size) throw invalidWav()
  return pcm
}

export function wavHeader(frames: number, rate: 48000 | 16000 = RATE, channels: 1 | 2 = 2) {
  if (!Number.isInteger(frames) || frames <= 0 || frames > maxFrames + 1) throw invalidWav()
  const stride = channels * 2
  const size = frames * stride
  const bytes = new Uint8Array(44)
  const d = new DataView(bytes.buffer)
  const put = (p: number, v: string) => bytes.set(new TextEncoder().encode(v), p)
  put(0, 'RIFF')
  d.setUint32(4, size + 36, true)
  put(8, 'WAVEfmt ')
  d.setUint32(16, 16, true)
  d.setUint16(20, 1, true)
  d.setUint16(22, channels, true)
  d.setUint32(24, rate, true)
  d.setUint32(28, rate * stride, true)
  d.setUint16(32, stride, true)
  d.setUint16(34, 16, true)
  put(36, 'data')
  d.setUint32(40, size, true)
  return bytes
}
export function fromPcm(pcm: Blob): Wav {
  const frames = pcm.size / FRAME_BYTES
  return { blob: new Blob([wavHeader(frames), pcm], { type: 'audio/wav' }), frames, offset: 44 }
}

export function regionOkay(wav: Pick<Wav, 'frames'>, r: Region) {
  const { start_sample: s, end_sample: e } = r
  return Number.isInteger(s) && Number.isInteger(e) && s >= 0 && s < e && e <= wav.frames
}
const position = (wav: Wav, sample: number) => wav.offset + sample * FRAME_BYTES

/** Sequential PCM reads avoid opening a file-backed Blob once for every audio block. */
export async function* pcmBlocks(wav: Wav, frames: number, signal?: AbortSignal) {
  if (!Number.isSafeInteger(frames) || frames <= 0 || frames > maxFrames) throw invalidWav()
  const data = wav.blob.slice(wav.offset, position(wav, wav.frames))
  if (data.size !== wav.frames * FRAME_BYTES) throw invalidWav()
  for await (const chunk of byteBlocks(data, frames * FRAME_BYTES, signal)) {
    yield new Int16Array(chunk.buffer, 0, chunk.length / 2)
  }
}

export async function* byteBlocks(input: Blob, size: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!Number.isSafeInteger(size) || size < 1) throw invalid('数据块大小无效')
  const stream = input.stream()
  const reader = stream.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    let block = new Uint8Array(Math.min(size, input.size))
    let used = 0
    let total = 0
    for (;;) {
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      total += value.length
      for (let i = 0; i < value.length;) {
        const n = Math.min(block.length - used, value.length - i)
        block.set(value.subarray(i, i + n), used)
        used += n
        i += n
        if (used === block.length) {
          yield block
          signal?.throwIfAborted()
          block = new Uint8Array(block.length)
          used = 0
        }
      }
    }
    if (total !== input.size) throw invalidWav()
    if (used) yield block.subarray(0, used)
  } finally {
    signal?.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function cut(wav: Wav, r: Region) {
  if (!regionOkay(wav, r)) throw invalid('截取范围超出歌曲')
  return fromPcm(wav.blob.slice(position(wav, r.start_sample), position(wav, r.end_sample)))
}
export function replacement(result: Result): Region {
  return {
    start_sample: frame(result.replace_range.start_sec),
    end_sample: frame(result.replace_range.end_sec),
  }
}

/** Both endpoints are absolute song frames, even for a request that sent only a region. */
export function patch(song: Wav, clip: Wav, target: Region, uploaded?: Region): Wav {
  const { start_sample: a, end_sample: b } = target
  if (
    !regionOkay(song, target) ||
    b - a !== clip.frames ||
    (uploaded && (!regionOkay(song, uploaded) || a < uploaded.start_sample || b > uploaded.end_sample))
  ) {
    throw new ReSingError('invalid_patch', 'compose', '返回的替换范围与音频不匹配，已保留原版')
  }
  const blob = new Blob(
    [
      song.blob.slice(0, position(song, a)),
      clip.blob.slice(clip.offset, position(clip, clip.frames)),
      song.blob.slice(position(song, b)),
    ],
    { type: 'audio/wav' },
  )
  return { ...song, blob }
}
