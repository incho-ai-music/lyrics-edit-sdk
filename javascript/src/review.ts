import type { Transcription } from './contracts.js'
import { invalid } from './errors.js'
import { snapshot } from './snapshot.js'

/** A half-open range of original recognition lines. Never infer a new word alignment from an edit. */
export type SourceRange = readonly [number, number]
export type ReviewLine = Readonly<{ text: string; source: SourceRange | null }>

function validRange(range: SourceRange | null, count: number): range is SourceRange {
  return (
    Array.isArray(range) &&
    range.length === 2 &&
    Number.isInteger(range[0]) &&
    Number.isInteger(range[1]) &&
    range[0] >= 0 &&
    range[1] > range[0] &&
    range[1] <= count
  )
}

/** Restore a saved correction with its source ranges, or open a manual text without invented times. */
export function reviewLyrics(
  draft: Transcription,
  lyrics = draft.lyrics,
  sources?: readonly (SourceRange | null)[],
): readonly ReviewLine[] {
  const rows = lyrics.split(/\r\n?|\n/)
  const original = lyrics === draft.lyrics
  const mapped =
    sources?.length === rows.length &&
    sources.every((range, i) => {
      const prev = sources[i - 1]
      return (
        range === null ||
        (validRange(range, draft.lines.length) &&
          (!prev || (prev[0] <= range[0] && prev[1] <= range[1])))
      )
    })
  return snapshot(
    rows.map((text, i): ReviewLine => ({
      text,
      source: original ? [i, i + 1] : mapped ? sources[i] : null,
    })),
  )
}

/** Splitting a phrase keeps the same listening reference for all of its parts. */
export function editReviewLine(
  rows: readonly ReviewLine[],
  index: number,
  text: string,
): readonly ReviewLine[] {
  if (!Number.isInteger(index) || !rows[index]) throw invalid('校对行号无效')
  const values = text.split(/\r\n?|\n/).map((part) => ({ text: part, source: rows[index].source }))
  return snapshot(rows.toSpliced(index, 1, ...values))
}

function joinLyrics(first: string, next: string) {
  const left = first.trimEnd()
  const right = next.trimStart()
  const space = /[\p{Script=Latin}\d]$/u.test(left) && /^[\p{Script=Latin}\d]/u.test(right)
  return left + (space ? ' ' : '') + right
}

/** Merge adjacent corrections in [start, end). Retain the union of their recognition clips. */
export function mergeReviewLines(
  rows: readonly ReviewLine[],
  start: number,
  end = start + 2,
): readonly ReviewLine[] {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > rows.length ||
    end <= start + 1
  )
    throw invalid('请至少选择连续两句')
  const group = rows.slice(start, end)
  const first = group[0].source,
    last = group[group.length - 1].source
  const source: SourceRange | null =
    first && last && group.every((row) => row.source) ? [first[0], last[1]] : null
  const text = group.map((row) => row.text).reduce(joinLyrics)
  return snapshot(rows.toSpliced(start, group.length, { text, source }))
}

export function reviewWindow(draft: Transcription, row: ReviewLine) {
  const { source } = row
  if (!validRange(source, draft.lines.length)) return
  const [first, end] = source
  let endSec = draft.lines[first].end_sec
  for (let i = first + 1; i < end; i++) endSec = Math.max(endSec, draft.lines[i].end_sec)
  return { startSec: draft.lines[first].start_sec, endSec }
}

// One insertion, deletion or substitution. Repeated choruses need comparison, not automatic rewriting.
function similar(left: string[], right: string[]) {
  if (left.length > right.length) return similar(right, left)
  if (left.length < 4 || right.length - left.length > 1) return false
  let diff = 0
  for (let i = 0, j = 0; i < left.length; i++, j++) {
    if (left[i] === right[j]) continue
    if (++diff > 1) return false
    if (left.length < right.length) i--
  }
  return true
}

/** Pair repeated lines and near matches for human review. Punctuation and case are ignored. */
export function compareReviewLines(rows: readonly ReviewLine[]) {
  const groups = new Map<string, number[]>()
  for (const [i, row] of rows.entries()) {
    const key = row.text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}]/gu, '')
    if (!key) continue
    const indexes = groups.get(key)
    if (indexes) indexes.push(i)
    else groups.set(key, [i])
  }
  const matches: { first: readonly number[]; second: readonly number[] }[] = []
  const variants = Array.from(groups, ([key, indexes]) => ({ letters: [...key], indexes }))
  const repeats = variants.filter((v) => v.indexes.length > 1).map((v) => v.indexes)
  // The analysis contract admits up to 100 lines. Bound pair comparisons on long, unedited drafts.
  if (variants.length <= 200) {
    for (const [i, left] of variants.entries()) {
      for (let j = i + 1; j < variants.length; j++) {
        const right = variants[j]
        if (similar(left.letters, right.letters))
          matches.push({ first: left.indexes, second: right.indexes })
      }
    }
  }
  return snapshot({ matches, repeats })
}

/** Literal, non-overlapping replacements, scoped to individual lines, with a previewable count. */
export function replaceReviewText(rows: readonly ReviewLine[], find: string, replacement: string) {
  if (!find.trim() || !replacement.trim() || /[\r\n]/.test(find + replacement))
    throw invalid('请填写单行的原词和新词')
  let count = 0
  const changed: number[] = []
  const result = rows.map((row, index) => {
    if (find === replacement || !row.text.includes(find)) return row
    const parts = row.text.split(find)
    count += parts.length - 1
    changed.push(index)
    return { ...row, text: parts.join(replacement) }
  })
  return snapshot({ rows: result, count, changed })
}
