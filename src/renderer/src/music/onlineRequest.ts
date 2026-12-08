interface RequestLimits {
  signal?: AbortSignal
  timeoutMs: number
  maxBytes: number
}

export interface BoundedTextOptions extends Omit<RequestInit, 'signal'>, RequestLimits {
  httpError?: string
}

export function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError'
}

function cancellationError(signal: AbortSignal): Error {
  return isAbortError(signal.reason)
    ? (signal.reason as Error)
    : new DOMException('请求已取消', 'AbortError')
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancellationError(signal)
}

/** Deadline covers headers and body. Native bridges can only cancel the renderer's wait. */
async function withDeadline<T>(
  load: (signal: AbortSignal) => Promise<T>,
  { signal, timeoutMs }: Pick<RequestLimits, 'signal' | 'timeoutMs'>
): Promise<T> {
  throwIfAborted(signal)
  const controller = new AbortController()
  const forwardAbort = (): void => controller.abort(cancellationError(signal!))
  let rejectAbort!: (reason: unknown) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const onAbort = (): void => rejectAbort(controller.signal.reason)
  controller.signal.addEventListener('abort', onAbort, { once: true })
  signal?.addEventListener('abort', forwardAbort, { once: true })
  const timer = setTimeout(() => {
    const error = new Error('请求超时，请检查网络后重试')
    error.name = 'TimeoutError'
    controller.abort(error)
  }, timeoutMs)

  try {
    if (signal?.aborted) forwardAbort()
    // Attach race handlers before invoking even a synchronously throwing bridge/fetch stub.
    const pending = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason
      return load(controller.signal)
    })
    const value = await Promise.race([pending, aborted])
    if (controller.signal.aborted) throw controller.signal.reason
    return value
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forwardAbort)
    controller.signal.removeEventListener('abort', onAbort)
  }
}

function bodyLimitError(maxBytes: number): Error {
  const error = new Error(`响应内容过大（最多 ${maxBytes} 字节）`)
  error.name = 'BodyLimitError'
  return error
}

async function readText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  if (!response.body) {
    if (signal.aborted) throw signal.reason
    return ''
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let received = 0
  let complete = false
  const onAbort = (): void => { void reader.cancel(signal.reason).catch(() => undefined) }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (signal.aborted) throw signal.reason
    const declared = Number(response.headers.get('content-length'))
    if (declared > maxBytes) throw bodyLimitError(maxBytes)
    for (;;) {
      const { done, value } = await reader.read()
      if (signal.aborted) throw signal.reason
      if (done) {
        complete = true
        break
      }
      if (value.byteLength === 0) continue
      // Count the actual (decompressed) bytes, including when Content-Length is absent or false.
      if (value.byteLength > maxBytes - received) throw bodyLimitError(maxBytes)
      received += value.byteLength
      parts.push(decoder.decode(value, { stream: true }))
    }
    parts.push(decoder.decode())
    return parts.join('')
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (!complete) void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** No text()/json() fallback: both would buffer an unbounded response before checking its size. */
export function fetchBoundedText(url: string, options: BoundedTextOptions): Promise<string> {
  const { signal, timeoutMs, maxBytes, httpError = '网络请求失败', ...init } = options
  return withDeadline(async (requestSignal) => {
    const response = await fetch(url, { ...init, signal: requestSignal })
    if (requestSignal.aborted) {
      void response.body?.cancel(requestSignal.reason).catch(() => undefined)
      throw requestSignal.reason
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      if (requestSignal.aborted) throw requestSignal.reason
      throw new Error(`${httpError}（HTTP ${response.status}）`)
    }
    return readText(response, maxBytes, requestSignal)
  }, { signal, timeoutMs })
}

/** Check returned UTF-8 bytes as well; existing bridges expose neither streaming nor cancellation. */
export function readBoundedBridgeText(
  load: () => Promise<string>,
  options: RequestLimits
): Promise<string> {
  return withDeadline(async (signal) => {
    const text = await load()
    if (signal.aborted) throw signal.reason
    // Reject large strings before allocating a second buffer just to measure UTF-8 bytes.
    if (text.length > options.maxBytes || new TextEncoder().encode(text).byteLength > options.maxBytes) {
      throw bodyLimitError(options.maxBytes)
    }
    return text
  }, options)
}
