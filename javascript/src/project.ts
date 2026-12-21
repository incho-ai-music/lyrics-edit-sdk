import { z } from 'zod'
import { isBackup, openBackup } from './backup.js'
import { analyzedSchema, checked } from './contracts.js'
import { assertSong, type Song } from './editor.js'
import { ReSingError } from './errors.js'
import { snapshot } from './snapshot.js'
import { readWav } from './wav.js'

const metaSchema = analyzedSchema.extend({ title: z.string().min(1).max(512), ref: z.string().uuid() })
const magic = 'RESING01'
const META_LIMIT = 32 * 1024 ** 2
const MAX_PROJECT = META_LIMIT + 200 * 1024 ** 2 + 44

async function digest(blob: Blob) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
}

/** A portable snapshot of one adopted version. No keys, absolute paths or transient candidates. */
export async function saveProject(title: string, song: Song): Promise<Blob> {
  assertSong(song.wav, song)
  const { ref, analysis, support, warnings } = song
  const meta = checked(metaSchema, { title, ref, analysis, support, warnings }, '工程信息')
  const info = new TextEncoder().encode(JSON.stringify(meta))
  if (info.length > META_LIMIT) throw new ReSingError('project_too_large', 'project', '工程描述过大')
  const size = new Uint8Array(4)
  new DataView(size.buffer).setUint32(0, info.length, true)
  const payload = new Blob([magic, size, info, song.wav.blob])
  return new Blob([payload, await digest(payload)], { type: 'application/octet-stream' })
}

export async function openProject(file: Blob): Promise<{ title: string; song: Song }> {
  try {
    if (await isBackup(file)) {
      const { title, history } = await openBackup(file)
      return { title, song: history.current }
    }
    return await readProject(file)
  } catch (cause) {
    if (cause instanceof ReSingError && cause.stage === 'project') throw cause
    const message = cause instanceof ReSingError ? cause.message : '工程文件损坏或无法读取'
    throw new ReSingError('invalid_project', 'project', message, { cause })
  }
}

async function readProject(file: Blob) {
  if (file.size < 88 || file.size > MAX_PROJECT || (await file.slice(0, 8).text()) !== magic)
    throw new ReSingError('invalid_project', 'project', '请选择有效的 .resing 工程文件')
  const len = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true)
  if (len > META_LIMIT || len + 88 > file.size)
    throw new ReSingError('invalid_project', 'project', '工程文件不完整')
  const data = file.slice(0, -32)
  const [hash, actual] = await Promise.all([digest(data), file.slice(-32).arrayBuffer()])
  if (!new Uint8Array(actual).every((b, i) => hash[i] === b))
    throw new ReSingError('invalid_project', 'project', '工程校验失败，文件可能已损坏')
  const { title, ref, analysis, support, warnings } = checked(
    metaSchema,
    JSON.parse(await data.slice(12, 12 + len).text()),
    '工程信息',
  )
  const wav = await readWav(data.slice(12 + len, data.size, 'audio/wav'))
  const song = { wav, ref, analysis, support, warnings, id: crypto.randomUUID() }
  assertSong(wav, song)
  return { title, song: snapshot(song) }
}
