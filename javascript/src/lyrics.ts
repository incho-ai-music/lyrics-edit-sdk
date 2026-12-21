import type { Edit, Line, Support } from './contracts.js'
import { invalid } from './errors.js'

/** Keep display punctuation out of the service's half-open word indexes. */
export function tokens(line: Line) {
  let cursor = 0
  const parts = line.words.map(({ text }, i) => {
    const index = line.text.toLowerCase().indexOf(text.toLowerCase(), cursor)
    if (index < 0) return null
    const p = {
      before: line.text.slice(cursor, index),
      text: line.text.slice(index, index + text.length),
      index: i,
    }
    cursor = index + text.length
    return p
  })
  if (parts.every((p) => p !== null)) return { parts, tail: line.text.slice(cursor) }
  return {
    parts: line.words.map(({ text }, index) => ({
      index,
      text,
      before: index && /^[a-z0-9]/i.test(text) ? ' ' : '',
    })),
    tail: '',
  }
}
export function selectedText(line: Line, [start, end]: Edit['word_range']) {
  if (!start && end === line.words.length) return line.text
  return tokens(line)
    .parts.slice(start, end)
    .map((p, i) => (i ? p.before : '') + p.text)
    .join('')
}

const wordPattern =
  /\p{Script=Han}|[\p{Script=Latin}\p{Nd}][\p{Script=Latin}\p{M}\p{Nd}]*(?:['’-][\p{Script=Latin}\p{Nd}][\p{Script=Latin}\p{M}\p{Nd}]*)*/gu
const normalized = (word: string) => word.normalize('NFC').replaceAll('’', "'")

/** A null result means no sung word changed. Insertions and deletions include one adjacent anchor. */
export function lineEdit(line: Line, index: number, value: string): Edit | null {
  if (!line || !Number.isInteger(index) || index < 0 || !line.words.length)
    throw invalid('歌词行号无效')
  if (typeof value !== 'string' || /[\r\n\u2028\u2029]/.test(value))
    throw invalid('请一次只输入一行歌词，不能包含换行')
  const next = value.trim().normalize('NFC')
  if (!next) throw invalid('不能清空整句歌词')
  if (next === line.text.trim().normalize('NFC')) return null
  // Check all skipped text before narrowing the range, including both unchanged ends.
  if (/[^\p{P}\p{Zs}\t]/u.test(next.replace(wordPattern, '')))
    throw invalid('歌词中有不支持的字符，请使用中文、拉丁字母、数字或标点')
  const words = [...next.matchAll(wordPattern)]
  if (!words.length) throw invalid('不能清空整句歌词，请保留至少一个字词')
  const target = words.map((w) => normalized(w[0]))
  const display = [...line.text.normalize('NFC').matchAll(wordPattern)].map((w) => normalized(w[0]))
  if (display.length === target.length && display.every((w, i) => w === target[i])) return null
  const current = line.words.map((w) => normalized(w.text))
  let left = 0,
    right = 0
  while (left < Math.min(current.length, words.length) && current[left] === target[left]) left++
  while (
    right < Math.min(current.length, words.length) - left &&
    current[current.length - 1 - right] === target[words.length - 1 - right]
  )
    right++
  if (left + right === current.length && current.length === words.length) return null
  if (left + right === Math.min(current.length, words.length)) {
    if (left) left--
    else if (right) right--
  }
  const last = words[words.length - 1 - right]
  const new_text = next.slice(words[left].index, last.index + last[0].length)
  if (new_text.length > 1000) throw invalid('修改内容最多 1,000 个字符')
  return {
    line_index: index,
    word_range: [left, current.length - right],
    new_text,
  }
}

export function lineWindow(line: Line, support: Support, index: number, duration: number) {
  const times = support.find((s) => s.line_index === index)?.words.map((w) => w.coverage) ?? []
  const start = Math.min(line.words[0].start_sec, ...times.map((t) => t.start_sec))
  const end = Math.max(line.words[line.words.length - 1].end_sec, ...times.map((t) => t.end_sec))
  return { start: Math.max(0, start - 0.55), end: Math.min(duration, end + 0.75) }
}
