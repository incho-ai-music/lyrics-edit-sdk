# 音潮开放平台 JavaScript SDK · 歌词编辑

`@resing/sdk` 0.7.1 支持 JavaScript 和 TypeScript。你可以用一行新歌词替换原唱中的一句，试听满意后导出整曲。平台负责识别、分析、预览和重唱，SDK 在本地剪切音频、把重唱片段拼回原曲并管理版本。

[在线体验 ReSing Studio](https://resing-studio.yinchaoyongxian.com/) · [开放平台文档](https://platform.yinchaoyongxian.com/docs/guides/lyric-edit) · [离线示例](examples/offline.mjs) · [真实请求示例](examples/replace-line.mjs)

## 先跑通离线示例

使用 Node.js 22.13 或更高版本和 npm。在仓库的 `javascript/` 目录中运行以下命令。

```sh
npm ci
npm run build
node examples/offline.mjs
```

示例在内存中合成 4 秒纯音，模拟平台对「风吹海面」的识别、分析、预览和重唱。示例把「海」改成「湖」，将这个字的 MIDI 音高从 67 调到 69，并输出更新后的 LRC 歌词。这里的 2 秒音频包含上下文，实际只替换其中 1 秒。示例运行时无需联网、密钥或歌曲文件。想保存合成音，可用 `node examples/offline.mjs edited.wav`，输出路径须尚不存在。

## 在项目里安装

安装包通过 GitHub Releases 分发，尚未发布到 npm。请在自己的项目目录运行以下命令。

```sh
npm install https://github.com/incho-ai-music/lyrics-edit-sdk/releases/download/v0.7.1/resing-sdk-0.7.1.tgz
node node_modules/@resing/sdk/examples/offline.mjs
```

使用 ESM 导入，Node.js 脚本可保存为 `.mjs`。浏览器项目需要支持 ESM 的打包工具及 HTTPS 或本机开发环境。类型声明随包提供。

**从 0.6 升级**时，先用旧版导出当前版本的 WAV 和歌词。0.7 系列严格校验音符字段，含 `velocity` 或 `source` 的工程和备份不能直接打开。升级后重新调用 `Editor.load` 分析已导出的音频和歌词。重新分析不会恢复撤销历史和未采用的候选。

## 在 Node.js 服务中修改一句

1. 准备整曲 `song.wav`，时长 2 秒至 8 分钟，格式为 **48 kHz、双声道、PCM16 WAV**。单次请求含表单和参数最多 200 MiB。其他音频可用 `ffmpeg -i input.mp3 -ar 48000 -ac 2 -c:a pcm_s16le song.wav` 转换。
2. 将对应原词保存为 UTF-8 编码的 `lyrics.txt`，每行一句，重复的副歌也要按演唱顺序写全。最多 100 句、20,000 个字符。下例要求原词至少两句。
3. 在服务端将 `PLATFORM_BASE_URL` 设为 `https://open.yinchaoyongxian.com/api/v1`，将[开放平台 API Key](https://platform.yinchaoyongxian.com/console/api-keys) 保存到 `PLATFORM_API_KEY`。

下面的脚本将上传整曲及原词进行分析，再预览、生成并采用新唱词。局部编辑目前免费，详见[计费说明](https://platform.yinchaoyongxian.com/docs/quickstart/billing)。行号从 0 开始，`1` 对应第二句。

```js
import { readFile, writeFile } from 'node:fs/promises'
import { Editor, PlatformClient } from '@resing/sdk'

const baseUrl = process.env.PLATFORM_BASE_URL
const apiKey = process.env.PLATFORM_API_KEY
if (!baseUrl || !apiKey) throw new Error('请配置平台地址和密钥')

const client = new PlatformClient({ baseUrl, apiKey })
const wav = new Blob([await readFile('song.wav')], { type: 'audio/wav' })
const lyrics = (await readFile('lyrics.txt', 'utf8')).trim()
const editor = await Editor.load(client, wav, lyrics)
await editor.replaceLine(1, '我把星光寄给你')

const edited = new Uint8Array(await editor.exportWav().arrayBuffer())
await writeFile('edited.wav', edited, { flag: 'wx' })
await writeFile('edited.lrc', editor.exportLrc(), { flag: 'wx' })
```

也可在 SDK 源码目录直接执行 [命令行示例](examples/replace-line.mjs)。请指定新的输出文件名。如果平台建议扩大重唱范围，脚本会在生成前停止，并显示需要确认的歌词和字词区间。

```sh
node examples/replace-line.mjs song.wav lyrics.txt 1 '我把星光寄给你' edited.wav
```

## 在浏览器中接入

浏览器只访问应用自己的同源服务。由服务端验证用户权限、限制可转发的路径、添加密钥并调用音潮开放平台。不要将平台密钥写入浏览器代码、客户端环境变量或本地存储。假设你的同源服务把 `/api/platform/lyrics-edits/*` 转到平台的 `/api/v1/lyrics-edits/*`，可以这样创建客户端。

```js
import { PlatformClient } from '@resing/sdk'

const client = new PlatformClient({ baseUrl: '/api/platform' })
```

## 没有原词时先识别

已有原词时可跳过这一步。以下代码复用前文的 `client` 和整曲 `wav`。

```js
import { recognitionWav, reviewLyrics } from '@resing/sdk'

const mono = await recognitionWav(wav)
const draft = await client.transcribe(mono, { language: 'zh' })
console.log(draft.warnings)
const rows = reviewLyrics(draft)
console.table(rows)
```

- 中文及中英混唱使用 `zh`，纯英文使用 `en`。`recognitionWav` 在本机生成 16 kHz 单声道 WAV，适合识别。
- 用 `draft.lines[i].start_sec` 和 `end_sec` 定位原唱，供用户逐句回听。可通过 `editReviewLine`、`mergeReviewLines` 和 `compareReviewLines` 校对文字与重复句。
- 将校对好的原词和 **48 kHz 双声道原曲** 传给 `Editor.load`。识别时间只供试听，实际重唱使用分析返回的字词和音符位置。

## 选择编辑方式

| 操作 | 调用 | 当前版本 |
| --- | --- | --- |
| 换词并采用 | `await editor.replaceLine(1, '我把星光寄给你')` | 返回采用后的整曲 |
| 先生成候选 | `await editor.generateLine(1, '我把星光寄给你')` | 调用 `editor.accept(candidate)` 后才更新 |
| 原词重唱 | `await editor.resingLine(1)` | 重新演唱并采用 |
| 修改多句 | `await editor.replaceLines([{ line: 1, text: '我把星光寄给你' }])` | 逐句采用，保留每一步 |
| 精确选择字词 | `editor.preview(edit)` → `editor.generate(prepared, options)` → `editor.accept(candidate)` | 由调用方确认并采用 |
| 撤销和重做 | `editor.undo()`、`editor.redo()` | 在本地切换整曲和配套分析 |

`replaceLine` 和 `generateLine` 根据整句新词自动选出有变化的连续区间。如果只改了显示标点或唱词没变，前者返回原版本，后者返回 `null`，两者都会跳过生成。批量编辑途中停止，已采用的结果仍留在 `editor.current`。可以继续处理剩余句子，或调用 `editor.restoreBatch()` 恢复到最近一批修改之前。

### 先确认范围，再试听和采用

`preview` 返回文字、音符、字音关系及重唱范围。真正的音频由 `generate` 生成。`word_range: [2, 4]` 表示选中第 3 和第 4 个字词。上传可能需要更多上下文，短歌甚至需要整曲。最终只会替换 `candidate.region` 指定的音频帧。

下面的 TypeScript 函数通过应用提供的 `confirm` 回调展示实际原词、最终歌词和上传秒数。如果平台在生成前要求补传其他区间，SDK 会再次调用这个回调。

```ts
import { lineEdit, planUpload, type AudioUpload, type Editor } from '@resing/sdk'

async function audition(
  editor: Editor,
  confirm: (upload: AudioUpload, finalText: string) => Promise<boolean>,
) {
  const edit = lineEdit(editor.current.analysis.lines[1], 1, '我把星光寄给你')
  if (!edit) return null
  const prepared = await editor.preview(edit)
  const upload = planUpload(editor.current, prepared)
  const option = prepared.preview[upload.plan]!
  if (!(await confirm(upload, option.final_text))) return null
  return editor.generate(prepared, {
    plan: upload.plan,
    allowExpanded: true,
    beforeUpload: (next) => (next.retry ? confirm(next, option.final_text) : true),
  })
}
```

使用 `upload.words`、`upload.wordRange`、`upload.durationSec` 和 `upload.wholeSong` 显示上传计划。只有用户确认后才设置 `allowExpanded: true`。直接调用 `generateLine` 或 `replaceLine` 时，如果当前方案扩大了范围，或只剩推荐方案，SDK 会抛出 `ConfirmationRequiredError`。可从异常中取得 `prepared`、`plan` 和 `option`，供用户核对。

用 `editor.exportWav()` 和 `candidate.song.wav.blob` 在同一位置对比试听。用户确认采用后调用 `editor.accept(candidate)`。如果原曲版本已变更，请基于新版本重新预览。

### 修改音符

根据 2026-12-22 版接口，`analysis.notes`、每个预览方案的 `notes` 和 `edit.note_changes.add` 都使用相同的三个字段。MIDI 音高 `pitch` 为 0 到 127 的整数，`start_sec` 和 `end_sec` 是从整曲开头算起的秒数。以下是一个完整音符。

```json
{ "pitch": 67, "start_sec": 2, "end_sec": 3 }
```

保留 `analysis` 原样，用 `edit.note_changes` 表达本次改动。假设第 3 个音符对应第一句「风吹海面」中的「海」，下面的请求预览把「海」改为「湖」，同时把音高从 67 改为 69。

```js
const prepared = await editor.preview({
  line_index: 0,
  word_range: [2, 3],
  new_text: '湖',
  note_changes: { update: [{ note_index: 2, pitch: 69 }] },
})
```

- `update` 只填 `note_index` 和要改的字段。`update` 和 `delete` 都按修改前的音符列表编号，删除不会改变本次请求中的其他下标。
- `add` 每项都要提供完整音符。手工提交 `edit.support` 时，按编辑前的顺序提供该句全部字词。若原有 N 个音符，则第一个新增音符的下标为 N。预览返回的 `support` 引用该方案自己的 `notes`。
- 只改旋律时，`new_text` 填选区原词。确认方案后，调用 `editor.generate(prepared)` 重唱。单句旋律调整使用 `preview` 和 `generate`，批量编辑只支持改词。

### 导出与保存

- `editor.exportWav()` 返回整曲 Blob，`editor.exportLrc()` 返回逐句歌词。`await encodeMp3(editor.exportWav())` 在本机编码为 320 kbps MP3，浏览器中建议放在 Worker 内运行。
- `saveProject(title, editor.current)` 保存单个版本。用 `new Editor(client, (await openProject(file)).song)` 恢复，无需重复分析。
- 如需保存撤销栈和试听片段，使用 `saveBackup`、`openBackup` 和 `Editor.fromHistory`。工程与备份含未加密的音频、歌词及分析，请妥善保管。

## 直接调用接口

`PlatformClient` 会在 `baseUrl` 后追加以下 POST 路径。识别、分析和重唱支持本地音频 Blob 或平台能下载的 HTTP(S) 音频地址。通过链接调用 `transcribe` 时，JSON 请求体不超过 16 KiB。`Editor` 需要本地 WAV 来剪切和拼接。

| 调用 | 路径 | 默认超时 |
| --- | --- | --- |
| `transcribe(audio, options)` | `/lyrics-edits/transcribe` | 525 秒 |
| `analyze(audio, lyrics, options)` | `/lyrics-edits/analyze` | 420 秒 |
| `preview({ analysis, edit }, options)` | `/lyrics-edits/preview` | 65 秒 |
| `edit(audio, params, options)` | `/lyrics-edits/edit` | 420 秒 |

`edit` 将平台的 ZIP 解为 `{ result, clip, requestId }`。手动上传片段时请传入整曲上的绝对起始帧 `audio_start_sample`，从第 0 帧开始也要填 `0`。上传整曲时省略该字段。拼接时使用 `result.replace_range` 指定的绝对秒数，并同步采用新的 `result.analysis`。

### 错误处理

- `ReSingError` 包含 `stage`、`code` 和可用的 `requestId`。平台返回的 `PlatformError` 还包含 HTTP `status` 和可用的 `retryAfter`。网络中断或超时时，先按请求编号核对处理结果，避免重复生成。
- 收到 `409 preview_changed` 时展示 `error.preview`，重新确认。只有收到 `400 audio_region_insufficient` 且上次上传了片段、平台给出的新范围有效时，编辑器才会重新裁剪并补传一次。
- 请求可传入 `signal` 取消本地等待。取消时平台可能已开始处理。使用 `onTiming` 记录请求、下载、解码耗时与请求编号，排查长音频的处理时间。

## 开发与许可

`npm test` 会先运行 TypeScript 构建，再运行离线测试。`npm pack` 会生成包含类型声明、示例和运行时代码的本地安装包。本项目采用 [MIT 许可](LICENSE)。依赖及 MP3 编码器的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
