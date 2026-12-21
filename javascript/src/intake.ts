import { platformFetch } from '#transport'
import { PlatformError, type ClientOptions } from './client.js'
import { analyzedSchema, checked, transcriptionSchema } from './contracts.js'
import { checkSignal, invalid, ReSingError } from './errors.js'
import { assertSong, type Song } from './editor.js'
import { readWav } from './wav.js'
import { recordTiming } from './timing.js'
import { snapshot } from './snapshot.js'

type Options = Pick<ClientOptions, 'baseUrl' | 'onTiming' | 'fetch'>
type Intake = 'transcribe' | 'analyze'
const limit = 200 * 1024 ** 2

/** Optional Studio BFF adapter. The public Platform endpoints keep their original wire format. */
export class StudioIntake {
  constructor(private readonly options: Options) {
    if (!options.baseUrl?.trim()) throw invalid('请提供 Studio 导入服务地址')
  }

  private async request<T>(
    action: Intake,
    file: Blob,
    params: object,
    signal: AbortSignal | undefined,
    parse: (audio: Blob, data: unknown) => Promise<T>,
  ) {
    checkSignal(signal, action)
    const json = new TextEncoder().encode(JSON.stringify(params))
    if (!file?.size || file.size + json.length > limit)
      throw invalid('音频和参数合计须在 200 MiB 以内', action)
    const send = this.options.fetch ?? platformFetch
    const timer = AbortSignal.timeout(600_000)
    const combined = signal ? AbortSignal.any([timer, signal]) : timer
    let requestId: string = crypto.randomUUID()
    const start = performance.now()
    let stage: 'request' | 'download' | 'decode' = 'request'
    try {
      const res = await send(this.options.baseUrl.replace(/\/+$/, '') + '/' + action, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: combined,
        headers: {
          'X-Request-Id': requestId,
          'X-ReSing-Client': 'studio',
          'X-ReSing-Json-Bytes': String(json.length),
          'Content-Type': 'application/octet-stream',
        },
        body: new Blob([json, file]),
      })
      const response = performance.now()
      requestId = res.headers.get('x-request-id') || requestId
      stage = 'download'
      if (!res.ok)
        throw new PlatformError(
          res.status,
          (await res.json().catch(() => null)) ?? {},
          res.headers,
          action,
          requestId,
        )
      const length = Number(res.headers.get('x-resing-json-bytes'))
      if (
        res.headers.get('content-type') !== 'application/octet-stream' ||
        !Number.isSafeInteger(length) ||
        length < 2 ||
        length > 32 * 1024 ** 2 ||
        Number(res.headers.get('content-length')) > limit
      ) {
        await res.body?.cancel()
        stage = 'decode'
        throw new Error('无效的导入响应')
      }
      const body = await res.blob()
      const downloaded = performance.now()
      stage = 'decode'
      if (
        body.size <= length + 44 ||
        body.size > limit ||
        (res.headers.has('content-length') &&
          !res.headers.has('content-encoding') &&
          Number(res.headers.get('content-length')) !== body.size)
      )
        throw new Error('导入音频不完整')
      const meta = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await body.slice(0, length).arrayBuffer()),
      )
      const result = await parse(body.slice(length, body.size, 'audio/wav'), meta)
      combined.throwIfAborted()
      recordTiming(
        this.options.onTiming,
        res.headers,
        { action, requestId, audioBytes: file.size, receivedBytes: body.size },
        start,
        response,
        downloaded,
      )
      return result
    } catch (cause) {
      checkSignal(signal, action)
      if (cause instanceof PlatformError) throw cause
      const code = timer.aborted
        ? 'timeout'
        : stage === 'request'
          ? 'network_error'
          : stage === 'download'
            ? 'download_failed'
            : 'invalid_response'
      throw new ReSingError(code, stage, '歌曲导入失败，请核对文件和平台结果', {
        action,
        requestId,
        cause,
      })
    }
  }

  async transcribe(file: Blob, language: 'zh' | 'en' = 'zh', signal?: AbortSignal) {
    if (language !== 'zh' && language !== 'en') throw invalid('请选择中文或英文', 'transcribe')
    return this.request('transcribe', file, { language }, signal, async (audio, data) => {
      const draft = checked(transcriptionSchema, data, '歌词识别结果')
      const header = new DataView(await audio.slice(0, 44).arrayBuffer())
      if (
        header.getUint32(0) !== 0x52494646 ||
        header.getUint32(8) !== 0x57415645 ||
        header.getUint32(4, true) !== audio.size - 8 ||
        header.getUint32(12) !== 0x666d7420 ||
        header.getUint32(16, true) !== 16 ||
        header.getUint32(28, true) !== 32000 ||
        header.getUint16(32, true) !== 2 ||
        audio.size % 2 ||
        header.getUint16(20, true) !== 1 ||
        header.getUint16(22, true) !== 1 ||
        header.getUint32(24, true) !== 16000 ||
        header.getUint16(34, true) !== 16 ||
        header.getUint32(36) !== 0x64617461 ||
        header.getUint32(40, true) !== audio.size - 44 ||
        Math.abs((audio.size - 44) / 32000 - draft.duration_sec) > 0.01
      )
        throw invalid('校对音频格式或时长不符')
      return { audio, draft }
    })
  }

  async analyze(file: Blob, lyrics: string, signal?: AbortSignal): Promise<Song> {
    if (!lyrics.trim() || [...lyrics].length > 20000)
      throw invalid('请提供有效的歌词，最多 20,000 个字符', 'analyze')
    const ref = crypto.randomUUID()
    return this.request(
      'analyze',
      file,
      { lyrics, client_edit_ref: ref },
      signal,
      async (audio, data) => {
        const state = checked(analyzedSchema, data, '分析结果')
        const wav = await readWav(audio)
        assertSong(wav, state)
        return snapshot({ ...state, wav, ref, id: crypto.randomUUID() })
      },
    )
  }
}
