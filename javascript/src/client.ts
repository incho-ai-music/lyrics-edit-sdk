import { recordTiming, type TimingHandler } from './timing.js'
import { platformFetch } from '#transport'
import { unzipSync } from 'fflate'
import {
  analyzedSchema,
  checkEdit,
  checked,
  notesSchema,
  previewSchema,
  regionSchema,
  resultSchema,
  transcriptionSchema,
} from './contracts.js'
import type {
  Analysis,
  Analyzed,
  Edit,
  Option,
  Preview,
  Region,
  Result,
  Transcription,
} from './contracts.js'
import { checkSignal, invalid, ReSingError, type Action } from './errors.js'
import { snapshot, type Immutable } from './snapshot.js'
import { readWav, type Wav } from './wav.js'

export type ClientOptions = {
  /** The Platform v1 API root, or ReSing's same-origin /api/platform proxy. */
  baseUrl: string
  /** Bearer key for trusted server processes only. */
  apiKey?: string
  headers?: RequestInit['headers']
  fetch?: typeof fetch
  timeoutMs?: number
  onTiming?: TimingHandler
}
export type RequestOptions = { signal?: AbortSignal; requestId?: string; client_edit_ref?: string }
export type PreviewInput = { analysis: Analysis; edit: Edit }
export type GenerateInput = PreviewInput & {
  use_recommendation?: boolean
  confirmed_preview?: Option
  audio_start_sample?: number
}
export type Bundle = { clip: Wav; result: Result; requestId?: string }

export class PlatformError extends ReSingError {
  override readonly name = 'PlatformError'
  readonly preview?: Immutable<Preview>
  readonly region?: Region
  readonly retryAfter?: string
  constructor(
    public readonly status: number,
    body: Record<string, unknown>,
    headers = new Headers(),
    action?: Action,
    requestId?: string,
  ) {
    const code =
      typeof body.code === 'string'
        ? body.code
        : status === 401
          ? 'unauthorized'
          : status === 403
            ? 'forbidden'
            : 'request_failed'
    super(
      code,
      'response',
      typeof body.message === 'string' ? body.message : '服务请求失败（HTTP ' + status + '）',
      {
        action,
        requestId: headers.get('x-request-id') || requestId,
        retryable: status === 429 || code === 'service_busy',
      },
    )
    if (code === 'preview_changed' && previewSchema.safeParse(body.preview).success)
      this.preview = snapshot(body.preview as Preview)
    if (code === 'audio_region_insufficient' && regionSchema.safeParse(body.audio_region).success)
      this.region = snapshot(body.audio_region as Region)
    this.retryAfter = headers.get('retry-after') ?? undefined
  }
}

async function unpack(data: ArrayBuffer): Promise<Bundle> {
  if (data.byteLength > 200 * 1024 ** 2) throw new Error('生成结果过大')
  const seen = new Set<string>()
  let files
  try {
    files = unzipSync(new Uint8Array(data), {
      filter(file) {
        if (
          !['result.json', 'audio.wav'].includes(file.name) ||
          seen.has(file.name) ||
          file.compression !== 0 ||
          file.originalSize !== file.size ||
          file.size > 100 * 1024 ** 2
        )
          throw new Error('zip')
        seen.add(file.name)
        return true
      },
    })
    if (seen.size !== 2) throw new Error('missing')
  } catch {
    throw new Error('生成包不完整，需要 audio.wav 和 result.json')
  }
  const result = checked(resultSchema, parseJson(files['result.json']), '生成结果')
  const clip = await readWav(new Blob([files['audio.wav']], { type: 'audio/wav' }))
  return { result, clip }
}

function parseJson(data: ArrayBuffer | Uint8Array) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data))
}

export async function decodeBundle(data: ArrayBuffer, requestId?: string): Promise<Bundle> {
  try {
    const bundle = await unpack(data)
    return requestId ? { ...bundle, requestId } : bundle
  } catch (cause) {
    const message =
      cause instanceof Error && !(cause instanceof SyntaxError) ? cause.message : '生成结果格式错误'
    throw new ReSingError('invalid_bundle', 'decode', message, { cause, action: 'edit', requestId })
  }
}

const timeouts = { transcribe: 525_000, analyze: 420_000, preview: 65_000, edit: 420_000 }

export class PlatformClient {
  readonly #headers: Headers
  readonly #base: string
  readonly #send: typeof fetch
  readonly #onTiming?: TimingHandler
  readonly #timeoutMs?: number

  constructor(options: ClientOptions) {
    if (!options.baseUrl?.trim()) throw invalid('请提供 Platform API 地址')
    if (options.apiKey !== undefined && !options.apiKey.trim())
      throw invalid('请提供有效的 Platform Key')
    const ms = options.timeoutMs
    if (ms !== undefined && (!Number.isInteger(ms) || ms < 1 || ms > 2_147_483_647))
      throw invalid('timeoutMs 必须是有效的正整数毫秒数')
    try {
      this.#headers = new Headers(options.headers)
      if (options.apiKey) this.#headers.set('Authorization', 'Bearer ' + options.apiKey.trim())
    } catch {
      throw invalid('请检查请求头和 Platform Key 的格式')
    }
    this.#base = options.baseUrl.trim().replace(/\/+$/, '')
    this.#send = options.fetch ?? platformFetch
    this.#timeoutMs = ms
    this.#onTiming = options.onTiming
  }

  private async request<T>(
    action: Action,
    params: object,
    audio: Blob | string | undefined,
    opts: RequestOptions,
    decode: (data: ArrayBuffer, requestId: string) => T | Promise<T>,
  ): Promise<T> {
    checkSignal(opts.signal, action)
    const recognition = action === 'transcribe'
    const payload = recognition ? params : { ...params, client_edit_ref: opts.client_edit_ref }
    const headers = new Headers(this.#headers)
    let requestId = opts.requestId ?? headers.get('x-request-id') ?? crypto.randomUUID()
    const validId = recognition ? /^[A-Za-z0-9._:-]{1,64}$/ : /^[!-~]{1,128}$/
    if (!validId.test(requestId)) throw invalid('请求编号格式无效', action)
    headers.set('X-Request-Id', requestId)
    let body: FormData | string
    if (audio instanceof Blob) {
      headers.delete('Content-Type')
      body = new FormData()
      body.set('audio', audio, recognition ? 'song' : 'audio.wav')
      if (recognition) {
        for (const [key, value] of Object.entries(params)) body.set(key, value)
      } else body.set('request', JSON.stringify(payload))
    } else {
      if (
        typeof audio === 'string' &&
        (!/^https?:\/\//.test(audio) || !URL.canParse(audio) || audio.length > 4096)
      )
        throw invalid('请提供有效的 HTTP 或 HTTPS 音频地址', action)
      if (action !== 'preview' && typeof audio !== 'string') throw invalid('缺少待处理的音频', action)
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify({ ...payload, audio_url: audio })
    }
    const timer = AbortSignal.timeout(this.#timeoutMs ?? timeouts[action])
    const signal = opts.signal ? AbortSignal.any([opts.signal, timer]) : timer
    const send = this.#send
    const url = this.#base + '/lyrics-edits/' + action
    const start = performance.now()
    let stage: 'request' | 'download' | 'decode' = 'request'
    try {
      const res = await send(url, {
        method: 'POST',
        body,
        headers,
        signal,
        redirect: 'error',
        cache: 'no-store',
      })
      const response = performance.now()
      requestId = res.headers.get('x-request-id') || requestId
      stage = 'download'
      if (!res.ok) {
        const fault = await res.json().catch((cause) => {
          if (!(cause instanceof SyntaxError)) throw cause
          return null
        })
        throw new PlatformError(res.status, fault ?? {}, res.headers, action, requestId)
      }
      const type = action === 'edit' ? 'application/zip' : 'application/json'
      if (res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type) {
        await res.body?.cancel()
        throw new ReSingError('unexpected_content_type', 'response', '服务未返回预期的 ' + type, {
          action,
          requestId,
        })
      }
      const data = await res.arrayBuffer()
      signal.throwIfAborted()
      stage = 'decode'
      const downloaded = performance.now()
      const result = await decode(data, requestId)
      recordTiming(
        this.#onTiming,
        res.headers,
        {
          action,
          requestId,
          audioBytes: audio instanceof Blob ? audio.size : 0,
          receivedBytes: data.byteLength,
        },
        start,
        response,
        downloaded,
      )
      return result
    } catch (cause) {
      if (cause instanceof ReSingError && cause.stage !== 'validation') throw cause
      const context = { cause, action, requestId }
      if (
        (signal.aborted && signal.reason !== timer.reason) ||
        (!timer.aborted && cause instanceof Error && cause.name === 'AbortError')
      )
        throw new ReSingError('aborted', stage, '已取消操作', context)
      if (timer.aborted || (cause instanceof Error && cause.name === 'TimeoutError'))
        throw new ReSingError('timeout', stage, '请求已超时，请先确认处理结果', context)
      if (stage === 'decode') {
        const message =
          cause instanceof Error && !(cause instanceof SyntaxError)
            ? cause.message
            : '服务返回的 JSON 格式错误'
        throw new ReSingError('invalid_response', stage, message, context)
      }
      if (stage === 'download') throw new ReSingError('download_failed', stage, '结果下载中断', context)
      throw new ReSingError('network_error', stage, '服务连接中断，请检查网络', context)
    }
  }

  /** Returns a reviewable draft. This never analyzes, edits or regenerates audio. */
  async transcribe(
    audio: Blob | string,
    opts: Pick<RequestOptions, 'signal' | 'requestId'> & { language?: 'zh' | 'en' } = {},
  ): Promise<Transcription> {
    if (typeof audio !== 'string' && (!audio?.size || audio.size > 200 * 1024 ** 2))
      throw invalid('请选择 200 MiB 以内的非空音频文件', 'transcribe')
    const language = opts.language ?? 'zh'
    if (language !== 'zh' && language !== 'en') throw invalid('请选择中文或英文', 'transcribe')
    return this.request('transcribe', { language }, audio, opts, (data) =>
      checked(transcriptionSchema, parseJson(data), '歌词识别结果'),
    )
  }
  async analyze(audio: Blob | string, lyrics: string, opts: RequestOptions = {}): Promise<Analyzed> {
    if (!lyrics.trim() || [...lyrics].length > 20000)
      throw invalid('请提供有效的歌词，最多 20,000 个字符', 'analyze')
    return this.request('analyze', { lyrics }, audio, opts, (data) =>
      checked(analyzedSchema, parseJson(data), '分析结果'),
    )
  }
  async preview({ analysis, edit }: PreviewInput, opts: RequestOptions = {}): Promise<Preview> {
    checkEdit(analysis, edit)
    checked(notesSchema, analysis.notes, '分析音符')
    return this.request('preview', { analysis, edit }, undefined, opts, (data) =>
      checked(previewSchema, parseJson(data), '预览方案'),
    )
  }
  async edit(audio: Blob | string, input: GenerateInput, opts: RequestOptions = {}): Promise<Bundle> {
    const { analysis, edit, use_recommendation, confirmed_preview, audio_start_sample } = input
    checkEdit(analysis, edit)
    checked(notesSchema, analysis.notes, '分析音符')
    if (confirmed_preview) checked(notesSchema, confirmed_preview.notes, '预览音符')
    return this.request(
      'edit',
      { analysis, edit, use_recommendation, confirmed_preview, audio_start_sample },
      audio,
      opts,
      decodeBundle,
    )
  }
}
