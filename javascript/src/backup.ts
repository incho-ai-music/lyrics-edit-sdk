import { z } from 'zod'
import { analyzedSchema, checked, editSchema, regionSchema, resultSchema } from './contracts.js'
import {
  assertSong,
  unpackCandidate,
  validateHistory,
  type CandidateClip,
  type EditorHistory,
  type Song,
} from './editor.js'
import { ReSingError } from './errors.js'
import { snapshot } from './snapshot.js'
import { byteBlocks, readWav, regionOkay, type Wav } from './wav.js'

/** Host applications must validate their own JSON details before using them. */
export type ProjectBackup = {
  title: string
  history: EditorHistory
  takes: readonly CandidateClip[]
  details?: unknown
}

const magic = 'RESING02'
const blockSize = 1024 ** 2
const maxSize = 1024 * blockSize
const maxInfo = 32 * blockSize
const index = z.number().int().nonnegative()
const id = z.string().min(1).max(256)
const state = analyzedSchema.extend({ ref: z.string().uuid(), id })
const blocks = z.array(index).min(1).max(200)
const manifest = z.object({
  title: z.string().min(1).max(512),
  limit: index,
  current: id,
  before: z.array(id).max(1000),
  after: z.array(id).max(1000),
  batch: z
    .object({ id, before: id, steps: z.array(z.object({ versionId: id, line: index })).min(1) })
    .optional(),
  songs: z
    .array(state.extend({ wav: blocks }))
    .min(1)
    .max(2002),
  takes: z
    .array(
      z.object({
        baseId: id,
        state,
        edit: editSchema,
        applied: resultSchema.shape.applied_edit,
        region: regionSchema,
        clip: blocks,
      }),
    )
    .max(5000),
  details: z.unknown().optional(),
  chunks: z
    .array(z.object({ size: index.min(1).max(blockSize), hash: z.string().regex(/^[a-f0-9]{64}$/) }))
    .max(8192),
})
const broken = () => new ReSingError('invalid_backup', 'project', '完整备份损坏或与歌曲版本不符')
const tooLarge = () =>
  new ReSingError('backup_too_large', 'project', '完整备份过大，请先导出单版本工程')

async function digest(data: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function versions(history: EditorHistory) {
  validateHistory(history)
  const songs = [history.current, ...history.before, ...history.after]
  const batch = history.batch
  if (batch && !songs.some((s) => s.id === batch.before.id)) songs.push(batch.before)
  return new Map(songs.map((s) => [s.id, s]))
}

function checkTakes(takes: readonly CandidateClip[], history: EditorHistory) {
  const songs = versions(history)
  const current = history.current
  const ids = new Set<string>()
  for (const take of takes) {
    const { state, clip, edit, applied, region } = take
    if (
      ids.has(state.id) ||
      state.id === take.baseId ||
      state.ref !== current.ref ||
      state.analysis.lines.length !== current.analysis.lines.length ||
      state.analysis.language !== current.analysis.language ||
      !state.analysis.lines[edit.line_index] ||
      applied.line_index !== edit.line_index ||
      !regionOkay(current.wav, region) ||
      region.end_sample - region.start_sample !== clip.frames ||
      clip.offset !== 44 ||
      clip.blob.size !== 44 + clip.frames * 4
    )
      throw broken()
    ids.add(state.id)
    assertSong(current.wav, state)
    // Archived takes can outlive their original base. They remain playable but cannot be adopted.
    const base = songs.get(take.baseId)
    if (base) unpackCandidate(base, take)
  }
  return songs
}

/** Only changed 1 MiB blocks cost additional space across the entire version history. */
export async function saveBackup(
  { title, history, takes, details }: ProjectBackup,
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted()
  const tracks = checkTakes(takes, history)
  const chunks: { size: number; hash: string }[] = []
  const payload: Blob[] = []
  const byHash = new Map<string, number>()
  let bytes = 0
  let logical = 0
  async function store(wav: Wav) {
    const ids: number[] = []
    logical += wav.blob.size
    if (logical > 16 * maxSize) throw tooLarge()
    for await (const block of byteBlocks(wav.blob, blockSize, signal)) {
      const hash = await digest(block)
      let key = byHash.get(hash)
      if (key === undefined) {
        bytes += block.length
        if (bytes > maxSize) throw tooLarge()
        key = chunks.length
        byHash.set(hash, key)
        chunks.push({ size: block.length, hash })
        payload.push(new Blob([block]))
      }
      ids.push(key)
    }
    return ids
  }
  const savedSongs = []
  for (const { wav, ...state } of tracks.values()) savedSongs.push({ ...state, wav: await store(wav) })
  const savedTakes = []
  for (const { clip, ...take } of takes) savedTakes.push({ ...take, clip: await store(clip) })
  const { current, before, after, batch, limit } = history
  const info = checked(
    manifest,
    {
      title,
      limit,
      current: current.id,
      before: before.map((s) => s.id),
      after: after.map((s) => s.id),
      batch: batch && { id: batch.id, steps: batch.steps, before: batch.before.id },
      songs: savedSongs,
      takes: savedTakes,
      details,
      chunks,
    },
    '工程备份',
  )
  const data = new TextEncoder().encode(JSON.stringify(info))
  if (data.length > maxInfo || bytes + data.length + 76 > maxSize) throw tooLarge()
  const size = new Uint8Array(4)
  new DataView(size.buffer).setUint32(0, data.length, true)
  const hash = await digest(data)
  signal?.throwIfAborted()
  return new Blob([magic, size, data, hash, ...payload], { type: 'application/octet-stream' })
}

export async function isBackup(file: Blob) {
  return (await file.slice(0, 8).text()) === magic
}

export async function openBackup(file: Blob, signal?: AbortSignal): Promise<ProjectBackup> {
  try {
    signal?.throwIfAborted()
    if (file.size < 76 || file.size > maxSize || !(await isBackup(file))) throw broken()
    const size = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true)
    if (size > maxInfo || size + 76 > file.size) throw broken()
    const data = new Uint8Array(await file.slice(12, 12 + size).arrayBuffer())
    if ((await digest(data)) !== (await file.slice(12 + size, 76 + size).text())) throw broken()
    const info = checked(
      manifest,
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)),
      '工程备份',
    )
    // Reopening a disk-backed File for every chunk makes large histories slow to restore.
    const parts: Blob[] = []
    const payload = file.slice(76 + size)
    if (info.chunks.reduce((total, part) => total + part.size, 0) !== payload.size) throw broken()
    let part = new Uint8Array(info.chunks[0]?.size ?? 0)
    let used = 0
    for await (const data of byteBlocks(payload, blockSize, signal)) {
      for (let pos = 0; pos < data.length;) {
        if (!part.length) throw broken()
        const n = Math.min(part.length - used, data.length - pos)
        part.set(data.subarray(pos, pos + n), used)
        pos += n
        used += n
        if (used === part.length) {
          if ((await digest(part)) !== info.chunks[parts.length].hash) throw broken()
          parts.push(new Blob([part]))
          part = new Uint8Array(info.chunks[parts.length]?.size ?? 0)
          used = 0
        }
      }
    }
    if (parts.length !== info.chunks.length) throw broken()
    let logical = 0
    async function join(ids: number[]) {
      signal?.throwIfAborted()
      const chunks = ids.map((i) => {
        if (!parts[i]) throw broken()
        logical += parts[i].size
        if (logical > 16 * maxSize) throw broken()
        return parts[i]
      })
      return readWav(new Blob(chunks, { type: 'audio/wav' }))
    }
    const tracks = new Map<string, Song>()
    for (const { wav, ...song } of info.songs) {
      if (tracks.has(song.id)) throw broken()
      tracks.set(song.id, snapshot({ ...song, wav: await join(wav) }))
    }
    const get = (key: string) => {
      const s = tracks.get(key)
      if (!s) throw broken()
      return s
    }
    const { batch } = info
    const history = snapshot({
      current: get(info.current),
      before: info.before.map(get),
      after: info.after.map(get),
      limit: info.limit,
      batch: batch && { ...batch, before: get(batch.before) },
    })
    const takes: CandidateClip[] = []
    for (const { clip, ...take } of info.takes)
      takes.push(snapshot({ ...take, clip: await join(clip) }))
    if (checkTakes(takes, history).size !== tracks.size) throw broken()
    signal?.throwIfAborted()
    return { title: info.title, history, takes, details: info.details }
  } catch {
    signal?.throwIfAborted()
    throw broken()
  }
}
