import { checkSignal, invalid } from './errors.js'
import { pcmBlocks, RATE, readWav, wavHeader } from './wav.js'

export type EncodeOptions = {
  signal?: AbortSignal
  /** Completed source frames, followed by total frames. */
  progress?: (completed: number, total: number) => void
}

/** Call inside a dedicated worker in a browser. Never sends audio over the network. */
export async function encodeMp3(input: Blob, { signal, progress }: EncodeOptions = {}): Promise<Blob> {
  checkSignal(signal)
  const wav = await readWav(input)
  const { default: open } = await import('@audio/encode-mp3')
  checkSignal(signal)
  const encoder = await open({ sampleRate: RATE, channels: 2, bitrate: 320, frames: wav.frames })
  try {
    const parts: BlobPart[] = []
    // Keep working memory independent of song length. LAME consumes planar float samples.
    let pos = 0
    for await (const pcm of pcmBlocks(wav, RATE * 2, signal)) {
      const end = pos + pcm.length / 2
      const left = new Float32Array(end - pos)
      const right = new Float32Array(end - pos)
      for (let i = 0; i < left.length; i++) {
        left[i] = pcm[2 * i] / 32768
        right[i] = pcm[2 * i + 1] / 32768
      }
      parts.push(new Uint8Array(encoder.encode([left, right])))
      pos = end
      progress?.(end, wav.frames)
    }
    checkSignal(signal)
    parts.push(new Uint8Array(encoder.flush()))
    // Overwrite the placeholder with the final Info frame (delay, padding, counts and seek TOC).
    const head = encoder.head?.()
    const data = new Blob(parts)
    if (!head?.length || data.size <= head.length) throw invalid('MP3 编码不完整')
    return new Blob([new Uint8Array(head), data.slice(head.length)], { type: 'audio/mpeg' })
  } finally {
    encoder.free()
  }
}

// A 3:1 rate change always samples the same filter phase. Match Studio FFmpeg's
// Kaiser-windowed low-pass response and mirror the song boundaries, including the tail.
const left = 49
const right = 50
function besselI0(x: number) {
  let sum = 1,
    term = 1
  for (let n = 1; n <= 32; n++) {
    term *= (x * x) / (4 * n * n)
    sum += term
  }
  return sum
}

function recognitionKernel() {
  const taps = Array.from({ length: left + right + 1 }, (_, i) => {
    const x = i - left
    const phase = (Math.PI * x * 0.97) / 3
    const window = besselI0(9 * Math.sqrt(1 - (x / right) ** 2))
    return window * (x ? Math.sin(phase) / phase : 1)
  })
  const total = taps.reduce((sum, x) => sum + x, 0)
  return Float32Array.from(taps, (v) => v / total)
}
const kernel = recognitionKernel()

/** Create a metadata-free 16 kHz mono PCM16 WAV from the editor's 48 kHz stereo PCM16. */
export async function recognitionWav(input: Blob, signal?: AbortSignal) {
  checkSignal(signal)
  const wav = await readWav(input)
  const frames = Math.round(wav.frames / 3)
  if (wav.frames < 2 * RATE || wav.frames > RATE * 480) throw invalid('歌曲时长须为 2 至 480 秒')
  const parts: BlobPart[] = [wavHeader(frames, 16000, 1)]
  const block = RATE * 2
  // Overlap both sides of a block. Never reopen disk-backed files for each filter window.
  const overlap = left + right
  const mono = new Float32Array(block + overlap + right)
  let buffered = left
  let emitted = 0
  const flush = (length: number) => {
    if (!emitted) for (let i = 1; i <= left; i++) mono[left - i] = mono[left + i]
    const output = new Int16Array(length)
    for (let j = 0; j < length; j++) {
      const center = 3 * j + left
      let sum = mono[center] * kernel[left] + mono[center + right] * kernel[overlap]
      for (let k = 0; k < left; k++) sum += (mono[3 * j + k] + mono[center + left - k]) * kernel[k]
      output[j] = Math.min(32767, Math.max(-32768, Math.round(Math.fround(sum))))
    }
    emitted += length
    parts.push(output)
  }
  for await (const pcm of pcmBlocks(wav, block, signal)) {
    for (let j = 0; j < pcm.length; j += 2) {
      mono[buffered++] = (pcm[j] + pcm[j + 1]) * 0.5
      if (buffered === block + overlap) {
        flush(block / 3)
        mono.copyWithin(0, block)
        buffered = overlap
      }
    }
  }
  for (let i = 0; i < right; i++) mono[buffered + i] = mono[buffered - i - 1]
  flush(frames - emitted)
  checkSignal(signal)
  return new Blob(parts, { type: 'audio/wav' })
}
