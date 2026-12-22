// node examples/offline.mjs [edited.wav]
// 演示只使用本地合成音和模拟响应，不会上传文件或调用真实模型。
import { writeFile } from 'node:fs/promises'
import { Editor, PlatformClient, lineEdit, planUpload } from '@resing/sdk'
import { offlineFetch, song } from './offline-data.mjs'

const client = new PlatformClient({
  baseUrl: 'https://offline.invalid/api/v1',
  fetch: offlineFetch,
})

// 有校对好的原词时可以跳过识别，将原词直接传给 Editor.load。
const draft = await client.transcribe(song, { language: 'zh' })
const editor = await Editor.load(client, song, draft.lyrics)
const edit = lineEdit(editor.current.analysis.lines[0], 0, '风吹湖面')
if (!edit) throw new Error('唱词没有变化')

// 本例中「海」对应第 3 个音符。保留原始分析，只提交要改的音高。
const note = editor.current.analysis.notes[2]
const prepared = await editor.preview({
  ...edit,
  note_changes: { update: [{ note_index: 2, pitch: 69 }] },
})
const plan = planUpload(editor.current, prepared)
const revised = prepared.preview[plan.plan].notes[2]
console.log('离线演示 · 4 秒合成音，模拟换词重唱')
console.log(`选词「${plan.words}」→「${edit.new_text}」，包含上下文的音频共 ${plan.durationSec} 秒`)
console.log(`第 3 个音符从 ${revised.start_sec} 到 ${revised.end_sec} 秒，MIDI 音高 ${note.pitch} → ${revised.pitch}`)

// 实际应用可以在 beforeUpload 中询问用户，在 accept 前播放 candidate.song.wav.blob。
const candidate = await editor.generate(prepared, {
  beforeUpload: (upload) => upload.durationSec <= 2,
})
editor.accept(candidate)
console.log(editor.exportLrc().trim())

const output = process.argv[2]
if (output) {
  await writeFile(output, new Uint8Array(await editor.exportWav().arrayBuffer()), { flag: 'wx' })
  console.log('已写入', output)
}
