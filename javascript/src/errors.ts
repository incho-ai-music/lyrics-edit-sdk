export type Action = 'analyze' | 'preview' | 'edit' | 'transcribe'
export type ErrorStage =
  | 'validation'
  | 'request'
  | 'response'
  | 'download'
  | 'decode'
  | 'confirmation'
  | 'compose'
  | 'version'
  | 'project'

type ErrorContext = {
  action?: Action
  requestId?: string
  retryable?: boolean
  cause?: unknown
}

/** Local and remote failures share one catch point. No request is retried based on retryable alone. */
export class ReSingError extends Error {
  readonly name: string = 'ReSingError'
  readonly action?: Action
  readonly requestId?: string
  readonly retryable: boolean
  constructor(
    readonly code: string,
    readonly stage: ErrorStage,
    message: string,
    context: ErrorContext = {},
  ) {
    super(message, { cause: context.cause })
    this.action = context.action
    this.requestId = context.requestId
    this.retryable = context.retryable ?? false
    if (code === 'aborted') this.name = 'AbortError'
  }
}

export function invalid(message: string, action?: Action) {
  return new ReSingError('invalid_input', 'validation', message, { action })
}

export function checkSignal(signal?: AbortSignal, action?: Action) {
  if (signal?.aborted)
    throw new ReSingError('aborted', 'request', '已取消操作', { action, cause: signal.reason })
}
