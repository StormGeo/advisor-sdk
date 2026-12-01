export interface MonitoringAlertLocation {
  id: number
  name: string
  latitude: string
  longitude: string
}

export interface MonitoringAlert {
  [field: string]: unknown
  alertId: number
  status: string
  text: string
  dateBegin: string
  dateEnd: string
  location: MonitoringAlertLocation
}

export interface MonitoringAlerts {
  [field: string]: unknown
  connectionId: string
  alerts: MonitoringAlert[]
}

export type AlertsSubscriptionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed"

export interface AlertsReconnectOptions {
  /** Maximum number of retries after the initial connection attempt. Default: 5. */
  maxRetries?: number
  /** Initial retry delay in milliseconds. Default: 1000. */
  initialDelayMs?: number
  /** Maximum exponential backoff delay in milliseconds. Default: 30000. */
  maxDelayMs?: number
  /** Random delay variation from 0 to 1. Default: 0.2. */
  jitter?: number
  /** A connection lasting this long resets the consecutive retry count. Default: 30000. */
  stableConnectionMs?: number
}

export interface AlertsSubscriptionOptions {
  onAlerts: (alerts: MonitoringAlerts) => void | Promise<void>
  onError?: (error: AlertsStreamError) => void | Promise<void>
  onStateChange?: (state: AlertsSubscriptionState) => void
  signal?: AbortSignal
  /** Time allowed to receive response headers and, separately, to read an HTTP error body. Default: 10000. */
  connectTimeoutMs?: number
  /** Time allowed without SSE bytes, including heartbeat comments. Default: 60000. */
  heartbeatTimeoutMs?: number
  reconnect?: AlertsReconnectOptions
}

export interface AlertsSubscriptionHandle {
  /** Current connection lifecycle state. */
  readonly state: AlertsSubscriptionState
  /** Resolves when the subscription releases its resources, even if a consumer callback is still running. */
  readonly closed: Promise<void>
  /** Closes the stream and cancels any pending retry. Safe to call more than once. */
  close(): void
}

export type AlertsStreamErrorKind = "http" | "network" | "timeout" | "protocol" | "callback"

export interface AlertsStreamErrorOptions {
  kind: AlertsStreamErrorKind
  retryable: boolean
  status?: number
  responseBody?: unknown
  retryAfterMs?: number
}

export class AlertsStreamError extends Error {
  readonly kind: AlertsStreamErrorKind
  readonly retryable: boolean
  readonly status?: number
  readonly responseBody?: unknown
  readonly retryAfterMs?: number

  constructor(message: string, options: AlertsStreamErrorOptions) {
    super(message)
    this.name = "AlertsStreamError"
    this.kind = options.kind
    this.retryable = options.retryable
    this.status = options.status
    this.responseBody = options.responseBody
    this.retryAfterMs = options.retryAfterMs
  }
}
