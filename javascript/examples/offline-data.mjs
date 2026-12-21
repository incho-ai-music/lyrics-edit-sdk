// 只模拟 offline.mjs 中「风吹海面」→「风吹湖面」这一例，四个字各对应一秒纯音。
import { FRAME_BYTES, RATE, fromPcm } from '@resing/sdk'
import { strToU8, zipSync } from 'fflate'

function tones(pitches) {
  const pcm = Buffer.alloc(pitches.length * RATE * FRAME_BYTES)
  for (const [i, pitch] of pitches.entries()) {
    const hz = 440 * 2 ** ((pitch - 69) / 12)
    for (let n = 0; n < RATE; n++) {
      const gain = Math.min(1, n / 480, (RATE - 1 - n) / 480)
      const value = Math.round(5000 * gain * Math.sin((2 * Math.PI * hz * n) / RATE))
      const offset = (i * RATE + n) * FRAME_BYTES
      pcm.writeInt16LE(value, offset)
      pcm.writeInt16LE(value, offset + 2)
    }
  }
  return fromPcm(new Blob([pcm])).blob
}

const pitches = [60, 64, 67, 60]
export const song = tones(pitches)
const original = '风吹海面'
const revised = '风吹湖面'
const interval = (i) => ({ start_sec: i, end_sec: i + 1 })

function analysis(text, notes) {
  const words = Array.from(text, (text, i) => ({ text, ...interval(i) }))
  return {
    language: 'zh',
    duration_sec: 4,
    lines: [{ text, words }],
    notes: notes.map((pitch, i) => ({ pitch, velocity: 80, ...interval(i) })),
    vocal_intervals: [{ start_sec: 0, end_sec: 4 }],
  }
}

const support = [
  {
    line_index: 0,
    words: pitches.map((_, i) => ({ word_index: i, coverage: interval(i), note_indices: [i] })),
  },
]
const selection = { line_index: 0, requested_word_range: [2, 3], applied_word_range: [2, 3] }
const updated = analysis(revised, [60, 64, 69, 60])
const current = {
  ...selection,
  final_text: revised,
  preview_words: updated.lines[0].words,
  notes: updated.notes,
  support,
  // 生成输入带前后各半秒上下文，结果只替换第 2 到 3 秒。
  audio_region: { start_sample: 1.5 * RATE, end_sample: 3.5 * RATE },
  warnings: [],
}

export async function offlineFetch(url) {
  switch (new URL(url).pathname) {
    case '/api/v1/lyrics-edits/transcribe':
      return Response.json({
        lyrics: original,
        duration_sec: 4,
        lines: [{ text: original, start_sec: 0, end_sec: 4 }],
        warnings: [],
      })
    case '/api/v1/lyrics-edits/analyze':
      return Response.json({ analysis: analysis(original, pitches), support, warnings: [] })
    case '/api/v1/lyrics-edits/preview':
      return Response.json({ current, recommended: null, warnings: [] })
    case '/api/v1/lyrics-edits/edit': {
      const result = {
        analysis: updated,
        support,
        warnings: [],
        audio: 'audio.wav',
        replace_range: interval(2),
        applied_edit: { ...selection, recommendation_applied: false },
      }
      const files = {
        'result.json': strToU8(JSON.stringify(result)),
        'audio.wav': new Uint8Array(await tones([69]).arrayBuffer()),
      }
      return new Response(zipSync(files, { level: 0 }), {
        headers: { 'Content-Type': 'application/zip' },
      })
    }
    default:
      throw new Error('未定义的离线请求 ' + url)
  }
}
