import { test } from "node:test"
import assert from "node:assert/strict"
import { setImmediate } from "node:timers"
import {
  PassThrough,
  Readable,
} from "node:stream"
import {
  AxiosHeaders,
  AxiosInstance,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios"

import { AdvisorCore } from "../src/AdvisorCore"
import {
  AlertsStreamError,
  AlertsSubscriptionHandle,
  MonitoringAlertsSnapshot,
  RealTimeAlert,
} from "../src/alertTypes"

const snapshot = {
  alerts: [],
  locations: [
    { id: 364, name: "São Paulo", latitude: "-23.55", longitude: "-46.63" },
  ],
}

const alert: RealTimeAlert = {
  status: "SEVERE",
  text: "Alerta de vento",
  dateBegin: "2026-11-18T13:00:00.000Z",
  dateEnd: "2026-11-18T19:00:00.000Z",
  location: {
    id: "364",
    name: "São Paulo",
    latitude: "-23.55",
    longitude: "-46.63",
  },
}

function createLocalAdvisor(
  adapter: (config: InternalAxiosRequestConfig) => AxiosResponse | Promise<AxiosResponse>,
): AdvisorCore {
  const advisor = new AdvisorCore({ token: "test-token", retries: 0, delay: 0 })
  const internal = advisor as unknown as { client: AxiosInstance }
  internal.client.defaults.adapter = async (config) => adapter(config)
  return advisor
}

function createResponse<T>(
  config: InternalAxiosRequestConfig,
  data: T,
  status: number,
  headers: Record<string, string>,
): AxiosResponse<T> {
  return {
    data,
    status,
    statusText: status === 200 ? "OK" : "Service Error",
    headers: new AxiosHeaders(headers),
    config,
  }
}

function streamResponse(
  config: InternalAxiosRequestConfig,
  write: (stream: PassThrough) => void,
): AxiosResponse<Readable> {
  const stream = new PassThrough()
  if (typeof config.signal?.addEventListener === "function") {
    config.signal.addEventListener("abort", () => stream.destroy(), { once: true })
  }
  setImmediate(() => write(stream))
  return createResponse(config, stream, 200, { "content-type": "text/event-stream; charset=utf-8" })
}

function writeSnapshot(stream: PassThrough, currentAlerts: unknown = snapshot): void {
  stream.write(`data: ${JSON.stringify({ currentAlerts })}\r\n\r\n`)
}

function writeAlert(stream: PassThrough): void {
  const frame = Buffer.from(`data: ${JSON.stringify({ alert })}\r\n\r\n`)
  const accent = frame.indexOf(Buffer.from("ã"))
  if (accent > 0) {
    stream.write(frame.subarray(0, accent + 1))
    stream.write(frame.subarray(accent + 1))
  } else {
    stream.write(frame)
  }
}

test("monitoring.subscribeAlerts parses the snapshot and live alerts in order", async () => {
  const accepts: string[] = []
  const requestedPaths: Array<string | undefined> = []
  const advisor = createLocalAdvisor((config) => {
    const accept = String(config.headers.get("Accept"))
    accepts.push(accept)
    requestedPaths.push(config.url)
    assert.equal(config.headers.get("x-advisor-token"), "test-token")

    if (config.url === "v1/monitoring/alerts/real-time") {
      assert.equal(accept, "text/event-stream")
      return streamResponse(config, (stream) => {
        writeSnapshot(stream)
        stream.write(": heartbeat\r\n\r\n")
        writeAlert(stream)
      })
    }

    return createResponse(config, { monitoring: snapshot }, 200, { "content-type": "application/json" })
  })
  advisor.setHeaderAccept("application/vnd.advisor+json")

  const callbacks: unknown[] = []
  let subscription: AlertsSubscriptionHandle | undefined
  subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: async (value) => {
      await Promise.resolve()
      callbacks.push({ kind: "snapshot", value })
    },
    onAlert: (value) => {
      callbacks.push({ kind: "alert", value })
      subscription?.close()
    },
    reconnect: { maxRetries: 0 },
  })

  await subscription.closed
  assert.deepEqual(callbacks, [
    { kind: "snapshot", value: snapshot },
    { kind: "alert", value: alert },
  ])

  await advisor.monitoring.getAlerts()
  assert.deepEqual(accepts, ["text/event-stream", "application/vnd.advisor+json"])
  assert.deepEqual(requestedPaths, ["v1/monitoring/alerts/real-time", "v1/monitoring/alerts"])
})

test("monitoring.subscribeAlerts normalizes a legacy snapshot before delivering live alerts", { timeout: 2000 }, async (t) => {
  const legacyAlert = {
    localeId: 364,
    status: alert.status,
    text: alert.text,
    dateBegin: alert.dateBegin,
    dateEnd: alert.dateEnd,
    metadata: { partial: false },
  }
  const legacySnapshot = {
    monitoring: { alerts: [legacyAlert] },
    locations: snapshot.locations,
  }
  const events: Array<MonitoringAlertsSnapshot | RealTimeAlert> = []
  const errors: AlertsStreamError[] = []
  const advisor = createLocalAdvisor((config) => streamResponse(config, (stream) => {
    writeSnapshot(stream, legacySnapshot)
    writeAlert(stream)
  }))
  const subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: (value) => { events.push(value) },
    onAlert: (value) => {
      events.push(value)
      subscription.close()
    },
    onError: (error) => { errors.push(error) },
    reconnect: { maxRetries: 0 },
  })
  t.after(() => subscription.close())

  await subscription.closed
  assert.deepEqual(errors, [])
  assert.deepEqual(events, [
    { ...legacySnapshot, alerts: [{ ...legacyAlert, location: { id: 364 } }] },
    alert,
  ])
})

test("monitoring.subscribeAlerts reconnects and delivers a fresh snapshot", async () => {
  let requestCount = 0
  const snapshots: unknown[] = []
  const errors: Array<{ kind: string; retryable: boolean }> = []
  const states: string[] = []
  let subscription: AlertsSubscriptionHandle | undefined
  const advisor = createLocalAdvisor((config) => {
    requestCount += 1
    return streamResponse(config, (stream) => {
      writeSnapshot(stream)
      if (requestCount === 1) {
        stream.end()
        return
      }
      writeAlert(stream)
    })
  })

  subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: (value) => { snapshots.push(value) },
    onAlert: () => subscription?.close(),
    onError: (error) => { errors.push({ kind: error.kind, retryable: error.retryable }) },
    onStateChange: (state) => { states.push(state) },
    reconnect: {
      maxRetries: 2,
      initialDelayMs: 1,
      maxDelayMs: 1,
      jitter: 0,
    },
  })

  await subscription.closed
  assert.equal(requestCount, 2)
  assert.deepEqual(snapshots, [snapshot, snapshot])
  assert.deepEqual(errors, [{ kind: "network", retryable: true }])
  assert.deepEqual(states, ["connecting", "connected", "reconnecting", "connected", "closed"])
  assert.equal(subscription.state, "closed")
})

test("monitoring.subscribeAlerts reports terminal authorization errors without retrying", async () => {
  let requestCount = 0
  const errors: Array<{ status?: number; retryable: boolean; responseBody?: unknown }> = []
  const advisor = createLocalAdvisor((config) => {
    requestCount += 1
    const body = Readable.from([JSON.stringify({ error: { message: "Invalid token" } })])
    return createResponse(config, body, 401, { "content-type": "application/json" })
  })

  const subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: () => undefined,
    onAlert: () => undefined,
    onError: (error) => {
      errors.push({
        status: error.status,
        retryable: error.retryable,
        responseBody: error.responseBody,
      })
    },
    reconnect: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 1, jitter: 0 },
  })

  await subscription.closed
  assert.equal(requestCount, 1)
  assert.deepEqual(errors, [{
    status: 401,
    retryable: false,
    responseBody: { error: { message: "Invalid token" } },
  }])
})

test("monitoring.subscribeAlerts retries after the HTTP error body stalls", { timeout: 2000 }, async (t) => {
  const errorBody = new PassThrough()
  const errors: AlertsStreamError[] = []
  const snapshots: MonitoringAlertsSnapshot[] = []
  let requestCount = 0
  const advisor = createLocalAdvisor((config) => {
    requestCount += 1
    if (requestCount === 1) {
      errorBody.write('{"error":')
      return createResponse(config, errorBody, 503, {
        "content-type": "application/json",
        "retry-after": "0",
      })
    }
    return streamResponse(config, writeSnapshot)
  })
  const subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: (value) => {
      snapshots.push(value)
      subscription.close()
    },
    onAlert: () => undefined,
    onError: (error) => { errors.push(error) },
    connectTimeoutMs: 25,
    reconnect: { maxRetries: 1, initialDelayMs: 1, maxDelayMs: 1, jitter: 0 },
  })
  t.after(() => subscription.close())

  await subscription.closed
  assert.equal(requestCount, 2)
  assert.equal(errorBody.destroyed, true)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].kind, "http")
  assert.equal(errors[0].status, 503)
  assert.equal(errors[0].retryable, true)
  assert.equal(errors[0].retryAfterMs, 0)
  assert.equal(errors[0].responseBody, undefined)
  assert.deepEqual(snapshots, [snapshot])
})

test("monitoring.subscribeAlerts can cancel a pending retry", async () => {
  let requestCount = 0
  let subscription: AlertsSubscriptionHandle | undefined
  const advisor = createLocalAdvisor((config) => {
    requestCount += 1
    const body = Readable.from([JSON.stringify({ error: { message: "Unavailable" } })])
    return createResponse(config, body, 503, { "content-type": "application/json" })
  })

  subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: () => undefined,
    onAlert: () => undefined,
    onError: () => subscription?.close(),
    reconnect: { maxRetries: 3, initialDelayMs: 60_000, maxDelayMs: 60_000, jitter: 0 },
  })

  await subscription.closed
  assert.equal(requestCount, 1)
  assert.equal(subscription.state, "closed")
})

test("monitoring.subscribeAlerts closes the request when its AbortSignal fires", async () => {
  const controller = new AbortController()
  let subscription: AlertsSubscriptionHandle | undefined
  const advisor = createLocalAdvisor((config) => streamResponse(config, () => undefined))

  subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: () => undefined,
    onAlert: () => undefined,
    signal: controller.signal,
  })
  setImmediate(() => controller.abort())

  await subscription.closed
  assert.equal(subscription.state, "closed")
})

for (const callback of ["onSnapshot", "onAlert", "onError"] as const) {
  test(`monitoring.subscribeAlerts can close and await closed in ${callback}`, { timeout: 2000 }, async (t) => {
    const called: string[] = []
    let stream: PassThrough | undefined
    const advisor = createLocalAdvisor((config) => streamResponse(config, (responseStream) => {
      stream = responseStream
      if (callback === "onError") {
        stream.write("data: not-json\r\n\r\n")
        return
      }
      writeSnapshot(stream)
      writeAlert(stream)
    }))
    let finishCallback!: () => void
    const callbackFinished = new Promise<void>((resolve) => { finishCallback = resolve })
    const subscription = advisor.monitoring.subscribeAlerts({
      onSnapshot: () => { called.push("onSnapshot") },
      onAlert: () => { called.push("onAlert") },
      onError: () => { called.push("onError") },
      [callback]: async () => {
        called.push(callback)
        subscription.close()
        await subscription.closed
        finishCallback()
      },
      reconnect: { maxRetries: 0 },
    })
    t.after(() => subscription.close())

    await Promise.all([subscription.closed, callbackFinished])
    assert.equal(subscription.state, "closed")
    assert.equal(stream?.destroyed, true)
    assert.deepEqual(called, callback === "onAlert" ? ["onSnapshot", "onAlert"] : [callback])
  })
}

test("monitoring.subscribeAlerts reports a malformed SSE message as a terminal protocol error", async () => {
  let requestCount = 0
  const errors: Array<{ kind: string; retryable: boolean }> = []
  const advisor = createLocalAdvisor((config) => {
    requestCount += 1
    return streamResponse(config, (stream) => {
      stream.end("data: not-json\r\n\r\n")
    })
  })

  const subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: () => undefined,
    onAlert: () => undefined,
    onError: (error) => { errors.push({ kind: error.kind, retryable: error.retryable }) },
    reconnect: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 1, jitter: 0 },
  })

  await subscription.closed
  assert.equal(requestCount, 1)
  assert.deepEqual(errors, [{ kind: "protocol", retryable: false }])
})

test("monitoring.subscribeAlerts reconnects after heartbeat inactivity expires", async () => {
  const errors: Array<{ kind: string; retryable: boolean }> = []
  const advisor = createLocalAdvisor((config) => streamResponse(config, () => undefined))
  const subscription = advisor.monitoring.subscribeAlerts({
    onSnapshot: () => undefined,
    onAlert: () => undefined,
    onError: (error) => { errors.push({ kind: error.kind, retryable: error.retryable }) },
    heartbeatTimeoutMs: 10,
    reconnect: { maxRetries: 0 },
  })

  await subscription.closed
  assert.deepEqual(errors, [{ kind: "timeout", retryable: true }])
})
