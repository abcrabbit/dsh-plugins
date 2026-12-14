/**
 * Minimal Chrome DevTools Protocol client.
 *
 * The DSH Host runs on a Node.js runtime that ships a WHATWG `WebSocket`
 * global, so the whole transport is dependency-free. One socket connects to
 * the browser-level endpoint; tabs are addressed with flat session ids
 * (`Target.attachToTarget { flatten: true }`) over that same socket.
 */

/** One CDP failure: a protocol error, a closed socket, or a timeout. */
export class CdpError extends Error {
  /**
   * @param {string} message human-readable detail.
   * @param {{ method?: string, code?: number }} [detail] failing command.
   */
  constructor(message, detail = {}) {
    super(message)
    this.name = 'CdpError'
    if (detail.method !== undefined) this.method = detail.method
    if (detail.code !== undefined) this.code = detail.code
  }
}

/** Whether this runtime can host a CDP WebSocket at all. */
export function webSocketAvailable() {
  return typeof globalThis.WebSocket === 'function'
}

/** One browser-level CDP connection. */
export class CdpConnection {
  /**
   * Open a connection to one CDP WebSocket endpoint.
   * @param {string} url browser-level `webSocketDebuggerUrl`.
   * @param {number} [timeoutMs] handshake budget.
   * @returns {Promise<CdpConnection>} live connection.
   */
  static async open(url, timeoutMs = 10000) {
    if (!webSocketAvailable()) {
      throw new CdpError('当前运行时没有 WebSocket，无法连接 Chrome DevTools')
    }
    const socket = new WebSocket(url)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          socket.close()
        } catch {}
        reject(new CdpError(`连接 DevTools 超时（${timeoutMs}ms）`))
      }, timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new CdpError('无法连接 DevTools WebSocket（浏览器可能已退出）'))
      }, { once: true })
    })
    return new CdpConnection(socket)
  }

  /** @type {WebSocket} */
  #socket
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, method: string }>} */
  #pending = new Map()
  /** @type {Map<string, Set<{ handler: (params: any, sessionId: string | undefined) => void }>>} */
  #listeners = new Map()
  /** @type {number} */
  #nextId = 1
  /** @type {boolean} */
  #closed = false

  /**
   * @param {WebSocket} socket an already-open socket.
   */
  constructor(socket) {
    this.#socket = socket
    socket.addEventListener('message', (event) => this.#receive(event.data))
    socket.addEventListener('close', () => this.#terminate('CDP 连接已关闭'))
    socket.addEventListener('error', () => this.#terminate('CDP 连接出错'))
  }

  /** Whether this connection can no longer be used. */
  get closed() {
    return this.#closed
  }

  /**
   * Subscribe to one CDP event. The listener also receives the flat session id.
   * @param {string} method exact event name, e.g. `Page.loadEventFired`.
   * @param {(params: any, sessionId: string | undefined) => void} handler listener.
   * @returns {() => void} unsubscribe.
   */
  on(method, handler) {
    let set = this.#listeners.get(method)
    if (set === undefined) {
      set = new Set()
      this.#listeners.set(method, set)
    }
    const entry = { handler }
    set.add(entry)
    return () => {
      set.delete(entry)
      if (set.size === 0) this.#listeners.delete(method)
    }
  }

  /**
   * Send one CDP command.
   * @param {string} method exact command name, e.g. `Page.navigate`.
   * @param {Record<string, unknown>} [params] command parameters.
   * @param {string} [sessionId] flat session id for a tab; omit for browser scope.
   * @param {number} [timeoutMs] reply budget.
   * @returns {Promise<any>} the command result.
   */
  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.#closed) return Promise.reject(new CdpError('CDP 连接已关闭', { method }))
    const id = this.#nextId++
    /** @type {Record<string, unknown>} */
    const message = { id, method, params }
    if (sessionId !== undefined) message.sessionId = sessionId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new CdpError(`CDP ${method} 超时（${timeoutMs}ms）`, { method }))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, timer, method })
      try {
        this.#socket.send(JSON.stringify(message))
      } catch (error) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new CdpError(`发送 CDP ${method} 失败: ${describeError(error)}`, { method }))
      }
    })
  }

  /** Close the socket and fail every outstanding command. */
  close() {
    if (this.#closed) return
    this.#terminate('CDP 连接已主动关闭')
    try {
      this.#socket.close()
    } catch {}
  }

  /**
   * Mark the connection unusable and reject every outstanding command.
   * @param {string} reason failure detail.
   */
  #terminate(reason) {
    if (this.#closed) return
    this.#closed = true
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer)
      this.#pending.delete(id)
      pending.reject(new CdpError(reason, { method: pending.method }))
    }
    this.#listeners.clear()
  }

  /**
   * Dispatch one inbound frame.
   * @param {unknown} raw WebSocket message payload.
   */
  #receive(raw) {
    if (typeof raw !== 'string') return
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id)
      if (pending === undefined) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error !== undefined) {
        pending.reject(new CdpError(
          String(message.error.message ?? 'CDP command failed'),
          { method: pending.method, code: message.error.code },
        ))
      } else {
        pending.resolve(message.result ?? {})
      }
      return
    }
    if (typeof message.method !== 'string') return
    const set = this.#listeners.get(message.method)
    if (set === undefined) return
    for (const entry of [...set]) {
      try {
        entry.handler(message.params, message.sessionId)
      } catch {}
    }
  }
}

/**
 * Render one thrown value as a message.
 * @param {unknown} error thrown value.
 * @returns {string} message text.
 */
export function describeError(error) {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/**
 * Fetch one JSON document with a hard timeout.
 * @param {string} url absolute URL.
 * @param {number} timeoutMs budget.
 * @returns {Promise<any>} parsed JSON.
 */
export async function fetchJson(url, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw new CdpError(`HTTP ${response.status} ${url}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}
