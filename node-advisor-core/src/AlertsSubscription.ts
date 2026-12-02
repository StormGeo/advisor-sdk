import { Readable } from "stream"
import { StringDecoder } from "string_decoder"
import {
  AxiosInstance,
  AxiosResponse,
} from "axios"

import {
  AlertsReconnectOptions,
  AlertsStreamError,
  AlertsSubscriptionHandle,
  AlertsSubscriptionOptions,
  AlertsSubscriptionState,
  MonitoringAlerts,
} from "./alertTypes"

const ALERTS_STREAM_PATH = "v1/monitoring/alerts/real-time"
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 60_000
const MAX_ERROR_BODY_BYTES = 64 * 1024

interface NormalizedReconnectOptions {
  maxRetries: number
  initialDelayMs: number
  maxDelayMs: number
  jitter: number
  stableConnectionMs: number
}

interface NormalizedOptions {
  onAlerts: AlertsSubscriptionOptions["onAlerts"]
  onError?: AlertsSubscriptionOptions["onError"]
  onStateChange?: AlertsSubscriptionOptions["onStateChange"]
  signal?: AbortSignal
  connectTimeoutMs: number
  heartbeatTimeoutMs: number
  reconnect: NormalizedReconnectOptions
}

class SseDataParser {
  private pendingLine = ""
  private dataLines: string[] = []
  private hasData = false
  private firstFeed = true

  feed(chunk: string): string[] {
    if (this.firstFeed) {
      this.firstFeed = false
      if (chunk.startsWith("\uFEFF")) chunk = chunk.slice(1)
    }

    this.pendingLine += chunk
    const messages: string[] = []
    let lineStart = 0

    for (let index = 0; index < this.pendingLine.length; index += 1) {
      const character = this.pendingLine[index]
      if (character !== "\n" && character !== "\r") continue
      if (character === "\r" && index === this.pendingLine.length - 1) break

      const line = this.pendingLine.slice(lineStart, index)
      if (character === "\r" && this.pendingLine[index + 1] === "\n") index += 1
      this.processLine(line, messages)
      lineStart = index + 1
    }

    this.pendingLine = this.pendingLine.slice(lineStart)
    return messages
  }

  private processLine(line: string, messages: string[]): void {
    if (line === "") {
      if (this.hasData) messages.push(this.dataLines.join("\n"))
      this.dataLines = []
      this.hasData = false
      return
    }

    if (line.startsWith(":")) return

    const separator = line.indexOf(":")
    const field = separator === -1 ? line : line.slice(0, separator)
    if (field !== "data") return

    let value = separator === -1 ? "" : line.slice(separator + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    this.dataLines.push(value)
    this.hasData = true
  }
}

export class AlertsSubscription implements AlertsSubscriptionHandle {
  private readonly options: NormalizedOptions
  private currentState: AlertsSubscriptionState = "connecting"
  private closedFlag = false
  private currentController?: AbortController
  private currentStream?: Readable
  private cancelRetryWait?: () => void
  private cancelCallbackWait?: () => void
  private connectedAt?: number
  private readonly externalAbortListener: () => void
  readonly closed: Promise<void>

  constructor(
    private readonly client: AxiosInstance,
    private readonly headers: Record<string, string>,
    options: AlertsSubscriptionOptions,
  ) {
    this.options = normalizeOptions(options)
    this.externalAbortListener = () => this.close()
    this.notifyState("connecting")

    if (this.options.signal?.aborted) this.close()
    else this.options.signal?.addEventListener("abort", this.externalAbortListener, { once: true })

    this.closed = this.run()
  }

  get state(): AlertsSubscriptionState {
    return this.currentState
  }

  close(): void {
    if (this.closedFlag) return
    this.closedFlag = true
    this.options.signal?.removeEventListener("abort", this.externalAbortListener)
    this.currentController?.abort()
    this.currentStream?.destroy()
    this.cancelRetryWait?.()
    this.cancelCallbackWait?.()
    this.setState("closed")
  }

  private async run(): Promise<void> {
    let retryCount = 0

    try {
      while (!this.closedFlag) {
        try {
          await this.connectOnce()
          if (this.closedFlag) return
          throw new AlertsStreamError("The alert stream ended unexpectedly.", {
            kind: "network",
            retryable: true,
          })
        } catch (error) {
          if (this.closedFlag) return

          const streamError = this.normalizeError(error)
          if (
            this.connectedAt !== undefined
            && Date.now() - this.connectedAt >= this.options.reconnect.stableConnectionMs
          ) {
            retryCount = 0
          }
          this.connectedAt = undefined
          await this.notifyError(streamError)
          if (this.closedFlag) return

          if (!streamError.retryable || retryCount >= this.options.reconnect.maxRetries) {
            this.close()
            return
          }

          retryCount += 1
          this.setState("reconnecting")
          if (this.closedFlag) return
          const delay = this.getRetryDelay(retryCount, streamError)
          if (!(await this.waitBeforeRetry(delay))) return
        }
      }
    } finally {
      this.options.signal?.removeEventListener("abort", this.externalAbortListener)
      this.currentStream?.destroy()
      this.currentStream = undefined
      this.currentController = undefined
      if (!this.closedFlag) this.close()
    }
  }

  private async connectOnce(): Promise<void> {
    const controller = new AbortController()
    this.currentController = controller
    let connectTimedOut = false
    let connectTimer: NodeJS.Timeout | undefined = setTimeout(() => {
      connectTimedOut = true
      controller.abort()
    }, this.options.connectTimeoutMs)

    let response: AxiosResponse<Readable>
    try {
      response = await this.client.request<Readable>({
        method: "GET",
        url: ALERTS_STREAM_PATH,
        headers: {
          ...this.headers,
          Accept: "text/event-stream",
        },
        responseType: "stream",
        signal: controller.signal,
        maxRedirects: 0,
        validateStatus: () => true,
      })
    } catch (error) {
      if (this.closedFlag) return
      if (connectTimedOut) {
        throw new AlertsStreamError("Timed out waiting for the alert stream response.", {
          kind: "timeout",
          retryable: true,
        })
      }
      throw this.networkError(error)
    } finally {
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = undefined
    }

    if (this.closedFlag) {
      response.data.destroy()
      return
    }
    this.currentStream = response.data

    if (response.status < 200 || response.status >= 300) {
      let responseBody: unknown
      try {
        responseBody = await readErrorBody(response.data, this.options.connectTimeoutMs)
      } catch {
        responseBody = undefined
      } finally {
        if (this.currentStream === response.data) this.currentStream = undefined
      }
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500
      throw new AlertsStreamError(
        getHttpErrorMessage(response.status, response.statusText, responseBody),
        {
          kind: "http",
          retryable,
          status: response.status,
          responseBody,
          retryAfterMs: parseRetryAfter(response.headers["retry-after"]),
        },
      )
    }

    const contentType = response.headers["content-type"]
    if (typeof contentType !== "string" || !contentType.toLowerCase().includes("text/event-stream")) {
      response.data.destroy()
      if (this.currentStream === response.data) this.currentStream = undefined
      throw new AlertsStreamError("The alert stream response is not text/event-stream.", {
        kind: "protocol",
        retryable: false,
        status: response.status,
      })
    }

    await this.readEvents(response.data, controller)
  }

  private async readEvents(stream: Readable, controller: AbortController): Promise<void> {
    const decoder = new StringDecoder("utf8")
    const parser = new SseDataParser()
    let receivedAlerts = false
    let timedOut = false
    let streamEnded = false
    let activityTimer: NodeJS.Timeout | undefined

    const clearActivityTimer = () => {
      if (activityTimer) clearTimeout(activityTimer)
      activityTimer = undefined
    }
    const resetActivityTimer = () => {
      clearActivityTimer()
      activityTimer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, this.options.heartbeatTimeoutMs)
    }

    resetActivityTimer()

    try {
      for await (const chunk of stream) {
        if (this.closedFlag) return
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        const text = decoder.write(bytes)
        if (!text) continue

        resetActivityTimer()
        const messages = parser.feed(text)
        for (const message of messages) {
          clearActivityTimer()
          receivedAlerts = await this.handleMessage(message, receivedAlerts)
          if (this.closedFlag) return
          resetActivityTimer()
        }
      }
      streamEnded = true
    } catch (error) {
      if (this.closedFlag) return
      if (timedOut) {
        throw new AlertsStreamError("The alert stream heartbeat timed out.", {
          kind: "timeout",
          retryable: true,
        })
      }
      if (error instanceof AlertsStreamError) throw error
      throw this.networkError(error)
    } finally {
      clearActivityTimer()
      if (!streamEnded) {
        controller.abort()
        stream.destroy()
      }
      if (this.currentStream === stream) this.currentStream = undefined
      if (this.currentController === controller) this.currentController = undefined
    }

    if (timedOut) {
      throw new AlertsStreamError("The alert stream heartbeat timed out.", {
        kind: "timeout",
        retryable: true,
      })
    }
    if (this.closedFlag) return
    throw new AlertsStreamError(
      receivedAlerts
        ? "The alert stream disconnected."
        : "The alert stream closed before its first alerts message.",
      { kind: "network", retryable: true },
    )
  }

  private async handleMessage(message: string, receivedAlerts: boolean): Promise<boolean> {
    let decoded: unknown
    try {
      decoded = JSON.parse(message)
    } catch {
      throw new AlertsStreamError("The alert stream sent invalid JSON.", {
        kind: "protocol",
        retryable: false,
      })
    }

    const alerts = normalizeMonitoringAlerts(decoded)
    if (!alerts) {
      throw new AlertsStreamError("The alert stream sent an invalid alerts message.", {
        kind: "protocol",
        retryable: false,
      })
    }

    try {
      await this.waitForCallback(() => this.options.onAlerts(alerts))
    } catch (error) {
      throw new AlertsStreamError(`The onAlerts callback failed: ${getErrorMessage(error)}`, {
        kind: "callback",
        retryable: false,
      })
    }

    if (this.closedFlag) return true
    if (!receivedAlerts) {
      this.connectedAt = Date.now()
      this.setState("connected")
    }

    return true
  }

  private getRetryDelay(retryNumber: number, error: AlertsStreamError): number {
    const { initialDelayMs, maxDelayMs, jitter } = this.options.reconnect
    const exponential = Math.min(maxDelayMs, initialDelayMs * (2 ** (retryNumber - 1)))
    const varied = Math.round(exponential * (1 + ((Math.random() * 2 - 1) * jitter)))
    const bounded = Math.min(maxDelayMs, Math.max(0, varied))
    if (error.retryAfterMs === undefined) return bounded
    return Math.min(2_147_483_647, Math.max(bounded, error.retryAfterMs))
  }

  private waitBeforeRetry(delayMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false
      const finish = (shouldContinue: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.cancelRetryWait === cancel) this.cancelRetryWait = undefined
        resolve(shouldContinue && !this.closedFlag)
      }
      const cancel = () => finish(false)
      const timer = setTimeout(() => finish(true), delayMs)
      this.cancelRetryWait = cancel
    })
  }

  private networkError(error: unknown): AlertsStreamError {
    return new AlertsStreamError(`Alert stream connection failed: ${getErrorMessage(error)}`, {
      kind: "network",
      retryable: true,
    })
  }

  private normalizeError(error: unknown): AlertsStreamError {
    if (error instanceof AlertsStreamError) return error
    return this.networkError(error)
  }

  private waitForCallback(callback: () => void | Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.cancelCallbackWait = resolve
      void Promise.resolve(callback()).then(resolve, reject)
    }).finally(() => {
      this.cancelCallbackWait = undefined
    })
  }

  private async notifyError(error: AlertsStreamError): Promise<void> {
    try {
      await this.waitForCallback(() => this.options.onError?.(error))
    } catch {
      // Error handlers belong to the consumer and must not create an unhandled rejection.
    }
  }

  private notifyState(state: AlertsSubscriptionState): void {
    try {
      const result: unknown = this.options.onStateChange?.(state)
      if (isPromiseLike(result)) void Promise.resolve(result).catch(() => undefined)
    } catch {
      // State handlers belong to the consumer and do not control stream lifecycle.
    }
  }

  private setState(state: AlertsSubscriptionState): void {
    if (this.currentState === state) return
    this.currentState = state
    this.notifyState(state)
  }
}

function normalizeOptions(options: AlertsSubscriptionOptions): NormalizedOptions {
  if (!options || typeof options.onAlerts !== "function") {
    throw new Error("onAlerts callback is required.")
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS
  const reconnectOptions: AlertsReconnectOptions = options.reconnect ?? {}
  const reconnect: NormalizedReconnectOptions = {
    maxRetries: reconnectOptions.maxRetries ?? 5,
    initialDelayMs: reconnectOptions.initialDelayMs ?? 1000,
    maxDelayMs: reconnectOptions.maxDelayMs ?? 30_000,
    jitter: reconnectOptions.jitter ?? 0.2,
    stableConnectionMs: reconnectOptions.stableConnectionMs ?? 30_000,
  }

  if (!Number.isSafeInteger(connectTimeoutMs) || connectTimeoutMs <= 0) {
    throw new Error("connectTimeoutMs must be a positive integer.")
  }
  if (!Number.isSafeInteger(heartbeatTimeoutMs) || heartbeatTimeoutMs <= 0) {
    throw new Error("heartbeatTimeoutMs must be a positive integer.")
  }
  if (!Number.isSafeInteger(reconnect.maxRetries) || reconnect.maxRetries < 0) {
    throw new Error("reconnect.maxRetries must be a non-negative integer.")
  }
  if (!Number.isSafeInteger(reconnect.initialDelayMs) || reconnect.initialDelayMs <= 0) {
    throw new Error("reconnect.initialDelayMs must be a positive integer.")
  }
  if (!Number.isSafeInteger(reconnect.maxDelayMs) || reconnect.maxDelayMs <= 0) {
    throw new Error("reconnect.maxDelayMs must be a positive integer.")
  }
  if (!Number.isFinite(reconnect.jitter) || reconnect.jitter < 0 || reconnect.jitter > 1) {
    throw new Error("reconnect.jitter must be between 0 and 1.")
  }
  if (!Number.isSafeInteger(reconnect.stableConnectionMs) || reconnect.stableConnectionMs <= 0) {
    throw new Error("reconnect.stableConnectionMs must be a positive integer.")
  }

  return {
    onAlerts: options.onAlerts,
    onError: options.onError,
    onStateChange: options.onStateChange,
    signal: options.signal,
    connectTimeoutMs,
    heartbeatTimeoutMs,
    reconnect,
  }
}

async function readErrorBody(stream: Readable, timeoutMs: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const timer = setTimeout(() => stream.destroy(), timeoutMs)
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const portion = bytes.subarray(0, MAX_ERROR_BODY_BYTES - totalBytes)
      chunks.push(portion)
      totalBytes += portion.length
      if (totalBytes === MAX_ERROR_BODY_BYTES) break
    }
  } finally {
    clearTimeout(timer)
  }

  const text = Buffer.concat(chunks).toString("utf8")
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function getHttpErrorMessage(status: number, statusText: string, responseBody: unknown): string {
  if (isRecord(responseBody)) {
    const error = responseBody.error
    if (typeof error === "string" && error) return `Alert stream failed with HTTP ${status}: ${error}`
    if (isRecord(error) && typeof error.message === "string") {
      return `Alert stream failed with HTTP ${status}: ${error.message}`
    }
    if (typeof responseBody.message === "string") {
      return `Alert stream failed with HTTP ${status}: ${responseBody.message}`
    }
  }
  if (typeof responseBody === "string" && responseBody) {
    return `Alert stream failed with HTTP ${status}: ${responseBody}`
  }
  return `Alert stream failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}.`
}

function parseRetryAfter(value: unknown): number | undefined {
  const header = Array.isArray(value) ? value[0] : value
  if (typeof header !== "string") return undefined

  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(header)
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now())
  return undefined
}

function normalizeMonitoringAlerts(value: unknown): MonitoringAlerts | undefined {
  if (!isRecord(value) || value.connectionId == null || !Array.isArray(value.alerts)) return undefined

  const requiredAlertFields = ["alertId", "status", "text", "dateBegin", "dateEnd", "location"]
  const requiredLocationFields = ["id", "name", "latitude", "longitude"]

  for (const alert of value.alerts) {
    if (!isRecord(alert) || !isRecord(alert.location)) return undefined
    if (requiredAlertFields.some((field) => !(field in alert))) return undefined
    const location = alert.location
    if (requiredLocationFields.some((field) => !(field in location))) return undefined
  }

  return value as unknown as MonitoringAlerts
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  return "Unknown error"
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object"
    && value !== null
    && "then" in value
    && typeof value.then === "function"
}
