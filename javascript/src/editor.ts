import { PlatformError, type PlatformClient, type Bundle } from './client.js'
import { analyzedSchema, checkEdit, checked } from './contracts.js'
import type { Analyzed, Edit, Plan, Preview, Region, Line, Option, Result } from './contracts.js'
import { checkSignal, invalid, ReSingError } from './errors.js'
import { lineEdit, selectedText } from './lyrics.js'
import { snapshot, type Immutable } from './snapshot.js'
import {
  cut,
  frame,
  FRAME_BYTES,
  patch,
  readWav,
  regionOkay,
  replacement,
  RATE,
  type Wav,
} from './wav.js'

export type Song = Immutable<Analyzed & { id: string; ref: string; wav: Wav }>
export type Prepared = Immutable<{ baseId: string; edit: Edit; preview: Preview }>
export type Candidate = Immutable<{
  baseId: string
  song: Song
  edit: Edit
  applied: Result['applied_edit']
  region: Region
}>
/** A portable, structured-cloneable audition. Only the replacement PCM is stored. */
export type CandidateClip = Immutable<
  Omit<Candidate, 'song'> & {
    state: Omit<Song, 'wav'>
    clip: Wav
  }
>
/** The previous whole song is retained once, independently of the bounded undo stack. */
export type BatchCheckpoint = Immutable<{
  id: string
  before: Song
  steps: { versionId: string; line: number }[]
}>
/** Exact order of the undo and redo stacks. The next action takes the last item. */
export type EditorHistory = Immutable<{
  current: Song
  before: Song[]
  after: Song[]
  limit: number
  batch?: BatchCheckpoint
}>

/** The audio file for one edit request, including surrounding context. Endpoints are exclusive. */
export type AudioUpload = Immutable<{
  plan: Plan
  lineIndex: number
  wordRange: Edit['word_range']
  words: string
  region: Region
  durationSec: number
  bytes: number
  wholeSong: boolean
  retry: boolean
}>
export type Generation = {
  signal?: AbortSignal
  plan?: Plan
  /** Permit a wider word range and, if no current option exists, the recommended option. */
  allowExpanded?: boolean
  wholeSong?: boolean
  /** Called before each audio request, including a changed region on retry. Return false to stop. */
  beforeUpload?: (upload: AudioUpload) => boolean | Promise<boolean>
}
export type LineChange = { line: number; text: string }
export type BatchProgress = {
  index: number
  total: number
  edit: Edit
} & ({ stage: 'preview' | 'edit'; candidate?: never } | { stage: 'accepted'; candidate: Candidate })
export type BatchOptions = Omit<Generation, 'plan'> & {
  /** Reuse the checkpoint id only when continuing an interrupted logical batch. */
  batchId?: string
  choose?: (prepared: Prepared, index: number) => Plan | Promise<Plan>
  onProgress?: (step: BatchProgress) => void
}

export function assertSong(wav: Wav, state: Immutable<Analyzed>) {
  const { analysis: a } = checked(analyzedSchema, state, '歌曲分析')
  if (Math.abs(wav.frames - frame(a.duration_sec)) > 1) throw invalid('整曲音频与分析时长不一致')
  for (const l of state.support) {
    const line = a.lines[l.line_index]
    if (
      !line ||
      l.words.some((w) => !line.words[w.word_index] || w.note_indices.some((i) => !a.notes[i]))
    )
      throw invalid('字音关系与歌曲版本不匹配')
  }
  for (const link of a.manual_links ?? []) {
    const line = a.lines[link.line_index]
    if (!line || !a.notes[link.note_index] || link.word_indices.some((i) => !line.words[i]))
      throw invalid('手工关联已失效')
  }
}

function requireBase(base: Song, id: string) {
  if (base.id !== id)
    throw new ReSingError('stale_version', 'version', '歌曲已被修改，请基于当前版本重新生成')
}

function matchesRange(
  base: Song,
  edit: Edit,
  applied: Pick<Option, 'line_index' | 'requested_word_range' | 'applied_word_range'>,
) {
  const [start, end] = applied.applied_word_range
  return (
    applied.line_index === edit.line_index &&
    String(applied.requested_word_range) === String(edit.word_range) &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start <= edit.word_range[0] &&
    end >= edit.word_range[1] &&
    end <= base.analysis.lines[edit.line_index]?.words.length
  )
}

/** Recheck persisted candidate metadata before making it available for audition or adoption. */
export function restoreCandidate(base: Song, candidate: Candidate): Candidate {
  requireBase(base, candidate.baseId)
  const { song, edit, applied, region } = candidate
  if (song.ref !== base.ref) throw new ReSingError('wrong_song', 'version', '候选来自另一首歌')
  if (!song.id || song.id === base.id)
    throw new ReSingError('invalid_version', 'version', '候选版本无效')
  checkEdit(base.analysis, edit)
  if (
    !matchesRange(base, edit, applied) ||
    song.analysis.language !== base.analysis.language ||
    song.analysis.lines.length !== base.analysis.lines.length
  )
    throw invalid('返回的句子或实际重唱范围与请求不一致')
  if (!regionOkay(base.wav, region) || song.wav.frames !== base.wav.frames)
    throw invalid('候选音频与原曲不匹配')
  assertSong(song.wav, song)
  return snapshot(candidate)
}

export function packCandidate(candidate: Candidate): CandidateClip {
  const { song, ...metadata } = candidate
  const { wav, ...state } = song
  return snapshot({ ...metadata, state, clip: cut(wav, candidate.region) })
}

/** Listening to clip.blob needs no base. Reassembly requires the exact original version. */
export function unpackCandidate(base: Song, packed: CandidateClip): Candidate {
  requireBase(base, packed.baseId)
  const { state, clip, ...metadata } = packed
  if (state.ref !== base.ref) throw new ReSingError('wrong_song', 'version', '候选来自另一首歌')
  if (clip.offset !== 44 || clip.blob.size !== 44 + clip.frames * FRAME_BYTES)
    throw invalid('候选音频片段不完整')
  const wav = patch(base.wav, clip, metadata.region)
  return restoreCandidate(base, { ...metadata, song: { ...state, wav } })
}

export function compose(
  base: Song,
  edit: Edit,
  { result, clip, requestId }: Bundle,
  uploaded?: Region,
  confirmed?: Option,
): Candidate {
  try {
    const { analysis, support, warnings, applied_edit: applied } = result
    if (confirmed) {
      if (
        !matchesRange(base, edit, confirmed) ||
        String(confirmed.applied_word_range) !== String(applied.applied_word_range)
      )
        throw invalid('返回的句子或实际重唱范围与请求不一致')
      const line = analysis.lines[edit.line_index]
      const words = confirmed.preview_words
      if (
        line?.text.normalize() !== confirmed.final_text.normalize() ||
        (words.length &&
          (words.length !== line.words.length ||
            words.some((w, i) => w.text.normalize() !== line.words[i].text.normalize())))
      )
        throw invalid('返回的歌词与已确认的预览不一致，已保留原版')
    }
    const region = replacement(result)
    if (uploaded && frame(analysis.duration_sec) !== frame(base.analysis.duration_sec))
      throw invalid('片段生成后整曲时长发生变化')
    const wav = patch(base.wav, clip, region, uploaded)
    const song = { wav, analysis, support, warnings, ref: base.ref, id: crypto.randomUUID() }
    return restoreCandidate(base, { baseId: base.id, song, edit, applied, region })
  } catch (cause) {
    throw new ReSingError(
      'composition_failed',
      'compose',
      cause instanceof Error ? cause.message : '生成结果无法回贴',
      { action: 'edit', requestId, cause },
    )
  }
}

export async function analyze(
  client: PlatformClient,
  blob: Blob,
  lyrics: string,
  signal?: AbortSignal,
): Promise<Song> {
  checkSignal(signal, 'analyze')
  const wav = await readWav(blob)
  if (wav.frames < 2 * RATE || wav.frames > 480 * RATE) throw invalid('歌曲时长须为 2 至 480 秒')
  const ref = crypto.randomUUID()
  const state = await client.analyze(blob, lyrics, { client_edit_ref: ref, signal })
  checkSignal(signal, 'analyze')
  assertSong(wav, state)
  return snapshot({ ...state, wav, ref, id: crypto.randomUUID() })
}

export async function prepare(
  client: PlatformClient,
  base: Song,
  edit: Edit,
  signal?: AbortSignal,
): Promise<Prepared> {
  const intent = snapshot(checkEdit(base.analysis, edit))
  const preview = await client.preview(
    { analysis: base.analysis, edit: intent },
    { signal, client_edit_ref: base.ref },
  )
  return snapshot({ baseId: base.id, edit: intent, preview })
}

export function isExpanded(option: Option) {
  return String(option.applied_word_range) !== String(option.requested_word_range)
}

export class ConfirmationRequiredError extends ReSingError {
  override readonly name = 'ConfirmationRequiredError'
  readonly option: Option
  constructor(
    readonly prepared: Prepared,
    readonly plan: Plan,
  ) {
    super(
      'confirmation_required',
      'confirmation',
      plan === 'recommended'
        ? '请先展示实际重唱范围并确认推荐方案'
        : '这句需要扩大重唱范围，请先确认实际选区',
      { action: 'edit' },
    )
    this.option = prepared.preview[plan]!
  }
}

function selectPlan(base: Song, prepared: Prepared, options: Generation) {
  requireBase(base, prepared.baseId)
  const { edit, preview } = prepared
  const plan = options.plan ?? (preview.current ? 'current' : 'recommended')
  const confirmed = preview[plan]
  if (!confirmed)
    throw new ReSingError(
      'plan_unavailable',
      'confirmation',
      preview.warnings[0]?.message || '没有可用的重唱方案，请调整选区或新词',
    )
  if (!matchesRange(base, edit, confirmed))
    throw new ReSingError('preview_mismatch', 'confirmation', '预览与选区不匹配，请重新预览')
  const frames = Math.max(base.wav.frames, frame(base.analysis.duration_sec))
  if (!regionOkay({ frames }, confirmed.audio_region))
    throw new ReSingError('preview_mismatch', 'confirmation', '预览音频范围超出整曲，请重新预览')
  if (
    options.allowExpanded !== true &&
    (isExpanded(confirmed) || (plan === 'recommended' && !options.plan))
  )
    throw new ConfirmationRequiredError(prepared, plan)
  return { plan, confirmed }
}

function uploadRegion(base: Song, option: Option, wholeSong?: boolean) {
  // Whole-song fallback covers the documented ±1 frame tolerance.
  const region = option.audio_region
  if (
    !wholeSong &&
    regionOkay(base.wav, region) &&
    region.end_sample <= frame(base.analysis.duration_sec)
  )
    return region
}

function describeUpload(
  base: Song,
  plan: Plan,
  option: Option,
  clip?: Region,
  retry = false,
): AudioUpload {
  const region = clip ?? { start_sample: 0, end_sample: base.wav.frames }
  const frames = region.end_sample - region.start_sample
  return snapshot({
    plan,
    lineIndex: option.line_index,
    wordRange: option.applied_word_range,
    words: selectedText(base.analysis.lines[option.line_index], option.applied_word_range),
    region,
    durationSec: frames / RATE,
    bytes: clip ? 44 + frames * FRAME_BYTES : base.wav.blob.size,
    wholeSong: frames === base.wav.frames,
    retry,
  })
}

/** Inspect a preview before confirming it. This does not grant permission to expand the selection. */
export function planUpload(
  base: Song,
  prepared: Prepared,
  options: Pick<Generation, 'plan' | 'wholeSong'> = {},
): AudioUpload {
  const { plan, confirmed } = selectPlan(base, prepared, { plan: options.plan, allowExpanded: true })
  return describeUpload(base, plan, confirmed, uploadRegion(base, confirmed, options.wholeSong))
}

export async function generate(
  client: PlatformClient,
  base: Song,
  prepared: Prepared,
  options: Generation = {},
): Promise<Candidate> {
  checkSignal(options.signal, 'edit')
  const intent = snapshot(prepared)
  const { edit } = intent
  const { plan, confirmed } = selectPlan(base, intent, options)
  const { beforeUpload, signal } = options
  let sent = uploadRegion(base, confirmed, options.wholeSong)
  async function authorize(retry: boolean) {
    if (!beforeUpload) return
    const decision = beforeUpload(describeUpload(base, plan, confirmed, sent, retry))
    let approved: boolean
    if (!signal || typeof decision === 'boolean') approved = await decision
    else {
      // Do not wait for a host application's open confirmation UI after cancellation.
      let cancel!: () => void
      const canceled = new Promise<false>((resolve) => {
        cancel = () => resolve(false)
      })
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once: true })
      try {
        approved = await Promise.race([decision, canceled])
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }
    checkSignal(signal, 'edit')
    if (approved !== true)
      throw new ReSingError('upload_declined', 'confirmation', '已停止上传音频', { action: 'edit' })
  }
  const send = (region?: Region) =>
    client.edit(
      region ? cut(base.wav, region).blob : base.wav.blob,
      {
        analysis: base.analysis,
        edit,
        confirmed_preview: confirmed,
        use_recommendation: plan === 'recommended',
        ...(region ? { audio_start_sample: region.start_sample } : {}),
      },
      { client_edit_ref: base.ref, signal },
    )
  let bundle: Bundle
  if (beforeUpload) await authorize(false)
  try {
    bundle = await send(sent)
  } catch (err) {
    // Only the explicit, pre-inference request for a different valid region can be repeated.
    if (
      !(err instanceof PlatformError) ||
      err.status !== 400 ||
      !sent ||
      !err.region ||
      !regionOkay(base.wav, err.region) ||
      err.region.end_sample > frame(base.analysis.duration_sec) ||
      (sent.start_sample === err.region.start_sample && sent.end_sample === err.region.end_sample)
    )
      throw err
    checkSignal(options.signal, 'edit')
    sent = err.region
    if (beforeUpload) await authorize(true)
    bundle = await send(sent)
  }
  checkSignal(options.signal, 'edit')
  if (
    bundle.result.applied_edit.recommendation_applied &&
    (plan !== 'recommended' || edit.support?.length)
  )
    throw new ReSingError('unconfirmed_recommendation', 'compose', '服务采用了未确认的推荐方案', {
      action: 'edit',
      requestId: bundle.requestId,
    })
  return compose(base, edit, bundle, sent, confirmed)
}

function checkCheckpoint(active: Song, value: BatchCheckpoint) {
  const { before, steps, id } = value
  if (
    !id?.trim() ||
    !steps.length ||
    !before.id ||
    before.ref !== active.ref ||
    before.wav.frames !== active.wav.frames ||
    !Number.isInteger(before.wav.offset) ||
    before.wav.offset < 44 ||
    before.wav.blob.size < before.wav.offset + FRAME_BYTES * before.wav.frames ||
    before.analysis.lines.length !== active.analysis.lines.length ||
    before.analysis.language !== active.analysis.language ||
    new Set([before.id, ...steps.map((step) => step.versionId)]).size !== steps.length + 1 ||
    steps.some(
      (step) => !step.versionId || !Number.isInteger(step.line) || !before.analysis.lines[step.line],
    )
  )
    throw invalid('批量修改记录与整曲不匹配')
  requireBase(active, steps[steps.length - 1].versionId)
  assertSong(before.wav, before)
}

export function validateHistory({ current, before, after, limit, batch }: EditorHistory) {
  const versions = [current, ...before, ...after]
  if (
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    before.length > limit ||
    new Set(versions.map((s) => s.id)).size !== versions.length
  )
    throw invalid('撤销或重做记录无效')
  for (const song of versions) {
    assertSong(song.wav, song)
    if (
      !song.id ||
      !song.ref ||
      song.ref !== current.ref ||
      song.wav.frames !== current.wav.frames ||
      song.analysis.lines.length !== current.analysis.lines.length ||
      song.analysis.language !== current.analysis.language
    )
      throw invalid('撤销记录与当前歌曲不匹配')
  }
  if (batch) {
    const tip = versions.find((s) => s.id === batch.steps.at(-1)?.versionId)
    if (!tip) throw invalid('找不到批量修改版本')
    checkCheckpoint(tip, batch)
  }
}

/** Group operations by version. A stale response can never replace a newer adopted edit. */
export class Editor {
  private before: Song[] = []
  private after: Song[] = []
  private active: Song
  private batch?: BatchCheckpoint
  constructor(
    readonly client: PlatformClient,
    song: Song,
    private readonly limit = 40,
  ) {
    assertSong(song.wav, song)
    this.active = snapshot(song)
  }
  static async load(client: PlatformClient, blob: Blob, lyrics: string, signal?: AbortSignal) {
    return new Editor(client, await analyze(client, blob, lyrics, signal))
  }
  exportHistory(): EditorHistory {
    const ids = new Set([this.active, ...this.before, ...this.after].map((s) => s.id))
    const last = this.batch?.steps.findLastIndex((step) => ids.has(step.versionId)) ?? -1
    const batch =
      this.batch && last >= 0
        ? { ...this.batch, steps: this.batch.steps.slice(0, last + 1) }
        : undefined
    return snapshot({
      current: this.active,
      before: this.before,
      after: this.after,
      limit: this.limit,
      batch,
    })
  }
  static fromHistory(client: PlatformClient, data: EditorHistory) {
    validateHistory(data)
    const editor = new Editor(client, data.current, data.limit)
    editor.before = data.before.map((s) => snapshot(s))
    editor.after = data.after.map((s) => snapshot(s))
    editor.batch = data.batch && snapshot(data.batch)
    return editor
  }
  get current(): Song {
    return this.active
  }
  get canUndo() {
    return this.before.length > 0
  }
  get canRedo() {
    return this.after.length > 0
  }
  /** An undo within a batch exposes only the prefix still applied to the current version. */
  get batchCheckpoint(): BatchCheckpoint | undefined {
    const batch = this.batch
    if (!batch) return
    const index = batch.steps.findIndex((step) => step.versionId === this.active.id)
    if (index < 0) return
    return index === batch.steps.length - 1
      ? batch
      : snapshot({ ...batch, steps: batch.steps.slice(0, index + 1) })
  }
  /** Attach a saved checkpoint after opening the corresponding adopted version. */
  loadBatchCheckpoint(value: BatchCheckpoint) {
    checkCheckpoint(this.active, value)
    this.batch = snapshot(value)
  }
  /** Restore all successful steps in one operation, including those evicted from normal undo. */
  restoreBatch(): Song {
    const checkpoint = this.batchCheckpoint
    if (!checkpoint) throw new ReSingError('stale_version', 'version', '当前版本没有可还原的批量修改')
    const start = this.before.findIndex((song) => song.id === checkpoint.before.id)
    this.before.splice(Math.max(0, start))
    this.after.push(this.active)
    this.active = checkpoint.before
    return this.active
  }
  preview(edit: Edit, signal?: AbortSignal): Promise<Prepared> {
    return prepare(this.client, this.active, edit, signal)
  }
  async generate(prepared: Prepared, options: Generation = {}): Promise<Candidate> {
    const base = this.active
    const { beforeUpload } = options
    const candidate = await generate(this.client, base, prepared, {
      ...options,
      beforeUpload:
        beforeUpload &&
        (async (upload) => {
          requireBase(this.active, base.id)
          const approved = await beforeUpload(upload)
          requireBase(this.active, base.id)
          return approved
        }),
    })
    requireBase(this.active, candidate.baseId)
    return candidate
  }
  /** Generate a full-song audition without adopting it. Unchanged sung words return null. */
  async generateLine(line: number, text: string, options: Generation = {}): Promise<Candidate | null> {
    checkSignal(options.signal)
    const edit = lineEdit(this.active.analysis.lines[line], line, text)
    if (!edit) return null
    return this.generate(await this.preview(edit, options.signal), options)
  }
  /** Diff, preview, generate and adopt a single line. A no-op creates no history point. */
  async replaceLine(line: number, text: string, options: Generation = {}): Promise<Song> {
    const candidate = await this.generateLine(line, text, options)
    checkSignal(options.signal)
    return candidate ? this.accept(candidate) : this.active
  }
  /** Intentionally regenerate the full line with its original words. */
  async resingLine(line: number, options: Generation = {}): Promise<Song> {
    const original = this.active.analysis.lines[line]
    if (!original || !Number.isInteger(line)) throw invalid('歌词行号无效')
    const edit: Edit = {
      line_index: line,
      word_range: [0, original.words.length],
      new_text: original.text,
    }
    const candidate = await this.generate(await this.preview(edit, options.signal), options)
    checkSignal(options.signal)
    return this.accept(candidate)
  }
  /** Validate all lines before the first request, then process changed lines in input order. */
  async replaceLines(changes: readonly LineChange[], options: BatchOptions = {}): Promise<Song> {
    checkSignal(options.signal)
    if (new Set(changes.map((change) => change.line)).size !== changes.length)
      throw invalid('同一句请合并为一处修改')
    const edits = changes.map(({ line, text }) =>
      lineEdit(this.active.analysis.lines[line], line, text),
    )
    return this.editMany(
      edits.filter((edit) => edit !== null),
      options,
    )
  }
  accept(candidate: Candidate, options: { batchId?: string } = {}): Song {
    const { song } = restoreCandidate(this.active, candidate)
    const { batchId } = options
    if (batchId !== undefined) {
      if (!batchId.trim()) throw invalid('请提供非空批次编号')
      const current = this.batchCheckpoint
      const previous = current?.id === batchId ? current : undefined
      this.batch = snapshot({
        id: batchId,
        before: previous?.before ?? this.active,
        steps: [...(previous?.steps ?? []), { versionId: song.id, line: candidate.edit.line_index }],
      })
    }
    this.pushUndo()
    this.after = []
    this.active = song
    return this.active
  }
  private pushUndo() {
    this.before.push(this.active)
    if (this.before.length > this.limit) this.before.shift()
  }
  undo(): Song {
    const last = this.before.pop()
    if (last) {
      this.after.push(this.active)
      this.active = last
    }
    return this.active
  }
  redo(): Song {
    const next = this.after.pop()
    if (next) {
      this.pushUndo()
      this.active = next
    }
    return this.active
  }
  exportWav() {
    return this.active.wav.blob
  }
  exportLrc() {
    return lrc(this.active.analysis.lines)
  }
  /** Serial, one independent line per item, with a history point after every accepted edit. */
  async editMany(edits: readonly Edit[], options: BatchOptions = {}): Promise<Song> {
    const {
      signal,
      onProgress,
      choose,
      allowExpanded,
      wholeSong,
      beforeUpload,
      batchId = crypto.randomUUID(),
    } = options
    if (!batchId.trim()) throw invalid('请提供非空批次编号')
    const queue = snapshot(edits)
    if (queue.some((edit) => edit.note_changes || edit.support))
      throw invalid('请在单句编辑中调整音符或字音关系')
    if (new Set(queue.map((edit) => edit.line_index)).size !== queue.length)
      throw invalid('同一句请合并为一处修改')
    const texts = queue.map((edit) => {
      checkEdit(this.active.analysis, edit)
      return JSON.stringify(this.active.analysis.lines[edit.line_index].words.map((w) => w.text))
    })
    let version = this.active.id
    for (const [index, edit] of queue.entries()) {
      checkSignal(signal)
      requireBase(this.active, version)
      if (
        JSON.stringify(this.active.analysis.lines[edit.line_index].words.map((w) => w.text)) !==
        texts[index]
      )
        throw new ReSingError('stale_lyrics', 'version', '后续歌词已变化，请重新确认选区')
      const info = { index, total: queue.length, edit }
      onProgress?.({ ...info, stage: 'preview' })
      checkSignal(signal)
      requireBase(this.active, version)
      const prepared = await this.preview(edit, signal)
      checkSignal(signal)
      requireBase(this.active, version)
      const plan = await choose?.(prepared, index)
      checkSignal(signal)
      const generation = { plan, signal, allowExpanded, wholeSong, beforeUpload }
      selectPlan(this.active, prepared, generation)
      onProgress?.({ ...info, stage: 'edit' })
      checkSignal(signal)
      requireBase(this.active, version)
      const candidate = await this.generate(prepared, generation)
      checkSignal(signal)
      this.accept(candidate, { batchId })
      version = this.active.id
      onProgress?.({ ...info, stage: 'accepted', candidate })
      requireBase(this.active, version)
    }
    return this.active
  }
}
export function lrc(lines: readonly Line[]) {
  return (
    lines
      .map((line) => {
        const t = Math.round(line.words[0].start_sec * 100)
        const two = (n: number) => String(n).padStart(2, '0')
        return (
          '[' +
          two(Math.floor(t / 6000)) +
          ':' +
          two(Math.floor((t / 100) % 60)) +
          '.' +
          two(t % 100) +
          ']' +
          line.text
        )
      })
      .join('\n') + '\n'
  )
}
