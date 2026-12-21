import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ConfirmationRequiredError,
  Editor,
  FRAME_BYTES,
  PlatformClient,
  RATE,
  lineEdit,
  openBackup,
  packCandidate,
  readWav,
  saveBackup,
  unpackCandidate,
} from '@resing/sdk'
import { offlineFetch, song } from '../examples/offline-data.mjs'

const baseUrl = 'https://offline.invalid/api/v1'
const target = '风吹湖面'

async function load(fetch = offlineFetch) {
  const client = new PlatformClient({ baseUrl, fetch })
  const draft = await client.transcribe(song)
  return Editor.load(client, song, draft.lyrics)
}

test('识别、分析、预览、重唱使用同一份原词和已确认方案，重唱只发送指定区间', async () => {
  const calls = []
  const editor = await load((url, init) => {
    calls.push({ url, ...init })
    return offlineFetch(url, init)
  })
  await editor.replaceLine(0, target)
  assert.deepEqual(
    calls.map(({ url, method }) => [url, method]),
    ['transcribe', 'analyze', 'preview', 'edit'].map((action) => [
      baseUrl + '/lyrics-edits/' + action,
      'POST',
    ]),
  )
  const [transcribe, analyze, preview, edit] = calls
  assert.equal(transcribe.body.get('language'), 'zh')
  assert.equal(transcribe.body.get('audio').size, song.size)
  const original = JSON.parse(analyze.body.get('request'))
  assert.equal(original.lyrics, '风吹海面')
  assert.equal(analyze.body.get('audio').size, song.size)
  const intent = JSON.parse(preview.body)
  assert.deepEqual(intent.edit, { line_index: 0, word_range: [2, 3], new_text: '湖' })
  assert.ok(original.client_edit_ref)
  assert.equal(intent.client_edit_ref, original.client_edit_ref)
  const request = JSON.parse(edit.body.get('request'))
  assert.equal(request.client_edit_ref, original.client_edit_ref)
  assert.deepEqual(request.edit, intent.edit)
  assert.deepEqual(request.analysis, intent.analysis)
  assert.equal(request.confirmed_preview.final_text, target)
  assert.equal(request.audio_start_sample, RATE * 1.5)
  const uploaded = await readWav(edit.body.get('audio'))
  assert.equal(uploaded.frames, 2 * RATE)
  const source = await readWav(song)
  assert.deepEqual(
    await uploaded.blob.slice(uploaded.offset).arrayBuffer(),
    await song
      .slice(source.offset + 1.5 * RATE * FRAME_BYTES, source.offset + 3.5 * RATE * FRAME_BYTES)
      .arrayBuffer(),
  )
})

test('采用前保留原版，采用后只改变第 2 到 3 秒，撤销和重做可恢复相应的音频及歌词', async () => {
  const editor = await load()
  const candidate = await editor.generateLine(0, target)
  assert.equal(editor.exportWav(), song)
  assert.equal(editor.exportLrc(), '[00:00.00]风吹海面\n')
  editor.accept(candidate)
  assert.equal(editor.exportLrc(), '[00:00.00]风吹湖面\n')
  assert.throws(() => editor.accept(candidate), { code: 'stale_version' })
  const data = await readWav(editor.exportWav())
  assert.equal(data.frames, 4 * RATE)
  const original = Buffer.from(await song.arrayBuffer())
  const edited = Buffer.from(await data.blob.arrayBuffer())
  const start = data.offset + 2 * RATE * FRAME_BYTES
  const end = data.offset + 3 * RATE * FRAME_BYTES
  assert.deepEqual(edited.subarray(0, start), original.subarray(0, start))
  assert.notDeepEqual(edited.subarray(start, end), original.subarray(start, end))
  assert.deepEqual(edited.subarray(end), original.subarray(end))
  editor.undo()
  assert.equal(editor.exportWav(), song)
  assert.equal(editor.current.analysis.lines[0].text, '风吹海面')
  editor.redo()
  assert.equal(editor.exportWav(), data.blob)
  assert.equal(editor.current.analysis.lines[0].text, target)
})

test('完整备份可以恢复编辑历史，并在原版上重新载入试听片段', async () => {
  const editor = await load()
  const candidate = await editor.generateLine(0, target)
  editor.accept(candidate)
  const backup = await saveBackup({
    title: '合成音',
    history: editor.exportHistory(),
    takes: [packCandidate(candidate)],
  })
  const { history, takes } = await openBackup(backup)
  const restored = Editor.fromHistory(editor.client, history)
  restored.undo()
  const recovered = unpackCandidate(restored.current, takes[0])
  assert.deepEqual(await recovered.song.wav.blob.arrayBuffer(), await editor.exportWav().arrayBuffer())
  assert.equal(restored.redo().id, recovered.song.id)
})

test('标点不需要重唱，拒绝上传时不会调用生成接口', async () => {
  const calls = []
  const editor = await load((url) => {
    calls.push(url.split('/').at(-1))
    return offlineFetch(url)
  })
  const original = editor.current
  assert.equal(await editor.replaceLine(0, '风吹海面。'), original)
  assert.deepEqual(calls, ['transcribe', 'analyze'])
  await assert.rejects(editor.replaceLine(0, target, { beforeUpload: () => false }), {
    code: 'upload_declined',
  })
  assert.deepEqual(calls, ['transcribe', 'analyze', 'preview'])
  assert.equal(editor.canUndo, false)
})

test('实际重唱范围扩大时必须重新确认', async () => {
  const editor = await load(async (url) => {
    const response = await offlineFetch(url)
    if (!url.endsWith('/preview')) return response
    const plan = await response.json()
    plan.current.applied_word_range = [1, 3]
    return Response.json(plan)
  })
  const edit = lineEdit(editor.current.analysis.lines[0], 0, target)
  const prepared = await editor.preview(edit)
  await assert.rejects(editor.generate(prepared), ConfirmationRequiredError)
  assert.equal(editor.exportWav(), song)
})

test('服务繁忙时保留请求编号和重试提示，避免重复提交', async () => {
  let attempts = 0
  const editor = await load((url) => {
    if (!url.endsWith('/edit')) return offlineFetch(url)
    attempts++
    return Response.json(
      { code: 'service_busy' },
      {
        status: 503,
        headers: { 'X-Request-Id': 'offline-test', 'Retry-After': '10' },
      },
    )
  })
  await assert.rejects(editor.replaceLine(0, target), {
    code: 'service_busy',
    status: 503,
    requestId: 'offline-test',
    retryAfter: '10',
  })
  assert.equal(attempts, 1)
  assert.equal(editor.exportWav(), song)
})

test('无效的重唱包不会替换当前版本', async () => {
  const editor = await load((url) =>
    url.endsWith('/edit')
      ? new Response('bad zip', { headers: { 'Content-Type': 'application/zip' } })
      : offlineFetch(url),
  )
  await assert.rejects(editor.replaceLine(0, target), { code: 'invalid_bundle' })
  assert.equal(editor.exportWav(), song)
  assert.equal(editor.canUndo, false)
})
