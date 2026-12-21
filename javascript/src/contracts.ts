import { z } from 'zod'
import { invalid } from './errors.js'
import type { Immutable } from './snapshot.js'

const index = z.number().int().nonnegative()
const unique = (values: number[]) => new Set(values).size === values.length
const seconds = z.number().nonnegative()
const midi = index.max(127)
const range = z.tuple([index, index]).refine(([a, b]) => a < b, '请至少选择一个字词')
const interval = z.object({ start_sec: seconds, end_sec: seconds })
export const transcriptionSchema = z
  .object({
    lyrics: z.string().min(1),
    duration_sec: seconds.min(2).max(480),
    lines: z.array(interval.extend({ text: z.string().min(1) })).min(1),
    warnings: z.array(z.string()),
  })
  .refine(
    (value) =>
      value.lyrics === value.lines.map((line) => line.text).join('\n') &&
      value.lines.every(
        (line, i) =>
          line.text.trim() &&
          !/[\r\n]/.test(line.text) &&
          line.start_sec < line.end_sec &&
          line.end_sec <= value.duration_sec &&
          (!i || value.lines[i - 1].start_sec <= line.start_sec),
      ),
    '识别行与原词或时间范围不一致',
  )
export type Transcription = z.infer<typeof transcriptionSchema>
const warning = z.object({ code: z.string(), message: z.string() })
const word = interval.extend({
  text: z.string().min(1),
  confidence: z.number().min(0).max(1).nullish(),
  edit_span_sec: z.tuple([seconds, seconds]).nullish(),
})
const note = interval.extend({ pitch: midi, velocity: midi, source: z.string().nullish() })
const manualLink = z.object({
  line_index: index,
  note_index: index,
  word_indices: z.array(index).min(1).refine(unique),
})
const line = z.object({ text: z.string(), words: z.array(word).min(1).max(1000) })
const analysis = z.object({
  language: z.enum(['en', 'zh']),
  duration_sec: seconds.min(2).max(480),
  lines: z.array(line).min(1).max(100),
  notes: z.array(note).max(20000),
  vocal_intervals: z.array(interval),
  manual_links: z.array(manualLink).nullish(),
})
const support = z.array(
  z.object({
    line_index: index,
    words: z.array(
      z.object({ word_index: index, coverage: interval, note_indices: z.array(index).refine(unique) }),
    ),
  }),
)
export const analyzedSchema = z.object({ analysis, support, warnings: z.array(warning) })
export const editSchema = z.strictObject({
  line_index: index,
  word_range: range,
  new_text: z
    .string()
    .max(1000)
    .refine((t) => t.trim().length > 0 && !/[\r\n\u2028\u2029]/.test(t), '请输入一行非空歌词'),
  note_changes: z
    .strictObject({
      update: z
        .array(
          z.strictObject({
            note_index: index,
            pitch: midi.optional(),
            start_sec: seconds.optional(),
            end_sec: seconds.optional(),
            velocity: midi.optional(),
          }),
        )
        .optional(),
      delete: z.array(index).optional(),
      add: z.array(note).optional(),
    })
    .optional(),
  support: support.optional(),
})
const selected = z.object({ line_index: index, requested_word_range: range, applied_word_range: range })
export const regionSchema = z
  .object({ start_sample: index, end_sample: index })
  .refine((r) => r.start_sample < r.end_sample)
const option = selected.extend({
  final_text: z.string(),
  preview_words: z.array(word),
  notes: z.array(note),
  support,
  audio_region: regionSchema,
  warnings: z.array(warning),
})
export const previewSchema = z.object({
  current: option.nullable(),
  recommended: option.nullable(),
  warnings: z.array(warning),
})
export const resultSchema = analyzedSchema.extend({
  audio: z.literal('audio.wav'),
  replace_range: interval,
  applied_edit: selected.extend({ recommendation_applied: z.boolean() }),
})

export type Analysis = Immutable<z.infer<typeof analysis>>
export type Analyzed = z.infer<typeof analyzedSchema>
export type Support = Immutable<Analyzed['support']>
export type Line = Analysis['lines'][number]
export type Word = Line['words'][number]
export type Note = Analysis['notes'][number]
export type Warning = Analyzed['warnings'][number]
export type Edit = Immutable<z.infer<typeof editSchema>>
export type Preview = z.infer<typeof previewSchema>
export type Option = Immutable<z.infer<typeof option>>
export type Result = z.infer<typeof resultSchema>
export type Region = z.infer<typeof regionSchema>
export type Plan = 'current' | 'recommended'

/** Validate the wire format without projecting away new optional fields or replacing omitted values. */
export function checked<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    throw invalid(what + '格式错误（' + (first.path.join('.') || '根节点') + '）')
  }
  return value as T
}

export function checkEdit(a: Analysis, e: Edit) {
  checked(editSchema, e, '修改内容')
  const line = a.lines[e.line_index]
  if (!line || e.word_range[1] > line.words.length) throw invalid('字词选区已失效，请重新选择')
  const changes = e.note_changes
  const deleted = changes?.delete ?? []
  const changed = [...deleted, ...(changes?.update ?? []).map((n) => n.note_index)]
  if (!unique(changed) || changed.some((k) => k >= a.notes.length))
    throw invalid('音符下标重复或无效，请重新选择')
  if (e.support) {
    const count = a.notes.length + (changes?.add?.length ?? 0)
    if (!unique(e.support.map((l) => l.line_index))) throw invalid('同一句的字音关系只能提交一次')
    for (const l of e.support) {
      if (
        l.words.length !== a.lines[l.line_index]?.words.length ||
        l.words.some(
          (w, i) =>
            w.word_index !== i ||
            !w.note_indices.length ||
            w.note_indices.some((k) => k >= count || deleted.includes(k)),
        )
      )
        throw invalid('请为原句的每个字词关联至少一个有效音符')
    }
  }
  return e
}
