import type { Action } from './errors.js'

export type RequestTiming = {
  action: Action
  requestId: string
  /** Audio payload, excluding JSON and multipart framing. */
  audioBytes: number
  receivedBytes: number
  /** Time until response headers, including upload and upstream processing. */
  requestMs: number
  downloadMs: number
  parseMs: number
  /** Studio Server-Timing. Platform time includes the upstream hop and model call. */
  uploadMs?: number
  queueMs?: number
  decodeMs?: number
  platformMs?: number
}

export type TimingHandler = (timing: RequestTiming) => void

/** Parse only the timings emitted by Studio. Ignore arbitrary proxy and CDN metrics. */
export function studioTimings(value: string | null) {
  const timings: Partial<
    Pick<RequestTiming, 'uploadMs' | 'queueMs' | 'decodeMs' | 'platformMs'> & { encodeMs: number }
  > = {}
  for (const field of (value ?? '').split(',')) {
    const [, name, duration] =
      /^\s*(upload|queue|decode|encode|platform);dur=([0-9]+(?:\.[0-9]+)?)\s*$/.exec(field) ?? []
    if (name && Number.isFinite(Number(duration))) {
      const key = (name + 'Ms') as keyof typeof timings
      timings[key] = Number(duration)
    }
  }
  return timings
}

export function recordTiming(
  callback: TimingHandler | undefined,
  headers: Headers,
  event: Pick<RequestTiming, 'action' | 'requestId' | 'audioBytes' | 'receivedBytes'>,
  start: number,
  response: number,
  downloaded: number,
) {
  if (!callback) return
  const metrics: RequestTiming = {
    ...event,
    requestMs: response - start,
    downloadMs: downloaded - response,
    parseMs: performance.now() - downloaded,
  }
  Object.assign(metrics, studioTimings(headers.get('Server-Timing')))
  try {
    void Promise.resolve(callback(metrics)).catch(() => {})
  } catch {
    // Observers cannot turn a completed edit into a retry.
  }
}
