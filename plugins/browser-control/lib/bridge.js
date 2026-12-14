/**
 * Request/response layer over the loopback WebSocket server.
 *
 * One Chrome extension service worker is the only expected peer. The bridge
 * tracks its lifecycle (connect, hello, disconnect), forwards its events, and
 * turns `op` calls into promises with timeouts. A heartbeat keeps the MV3
 * service worker alive and detects a dead peer.
 */
import { WsBridgeServer } from './ws-server.js'

/** How often the Host pings the extension. */
const HEARTBEAT_MS = 20000

/** A bridge failure with a stable code. */
export class BridgeError extends Error {
  /**
   * @param {string} message human-readable detail.
   * @param {{ code?: string }} [detail] stable failure code.
   */
  constructor(message, detail = {}) {
    super(message)
    this.name = 'BridgeError'
    if (detail.code !== undefined) this.code = detail.code
  }
}

/** Loopback bridge to the browser extension. */
export class ExtensionBridge {
  /**
   * @param {{ port: number, token: string, host?: string }} options bridge identity.
   */
  constructor(options) {
    this.port = options.port
    this.token = options.token
    this.host = options.host ?? '127.0.0.1'
    /** @type {WsBridgeServer | null} */
    this.server = null
    /** @type {any} */
    this.peer = null
    /** @type {Record<string, any> | null} */
    this.peerInfo = null
    /** @type {number} */
    this.lastSeenAt = 0
    /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, op: string }>} */
    this.pending = new Map()
    /** @type {Map<string, Set<(data: any) => void>>} */
    this.listeners = new Map()
    /** @type {NodeJS.Timeout | null} */
    this.heartbeat = null
    /** @type {number} */
    this.nextId = 1
  }

  /** Whether a peer is connected right now. */
  get connected() {
    return this.peer !== null && this.peer.closed !== true
  }

  /**
   * Start the loopback server (idempotent).
   * @returns {Promise<{ port: number }>} bound endpoint.
   */
  async start() {
    if (this.server !== null) return { port: this.port }
    const server = new WsBridgeServer({ port: this.port, token: this.token, host: this.host })
    server.connectionHandler = (peer) => this.#attach(peer)
    try {
      await server.start()
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      if (code === 'EADDRINUSE') {
        throw new BridgeError(
          `浏览器桥端口 ${this.port} 已被占用。请在插件配置里改 bridgePort，然后重新运行 browser action=setup。`,
          { code: 'PORT_IN_USE' },
        )
      }
      throw new BridgeError(`浏览器桥启动失败: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.server = server
    this.port = server.port
    return { port: this.port }
  }

  /**
   * Register an event listener from the extension.
   * @param {string} event event name (`hello`, `tab.updated`, `cdp`, `takeover`, `connect`, `disconnect`).
   * @param {(data: any) => void} handler listener.
   * @returns {() => void} unsubscribe.
   */
  on(event, handler) {
    let set = this.listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(handler)
    return () => set.delete(handler)
  }

  /**
   * Emit one event to listeners.
   * @param {string} event event name.
   * @param {any} data payload.
   */
  #emit(event, data) {
    const set = this.listeners.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      try {
        handler(data)
      } catch {}
    }
  }

  /**
   * Send one bridge request and await its reply.
   * @param {string} op operation name.
   * @param {Record<string, unknown>} [args] operation arguments.
   * @param {number} [timeoutMs] reply budget.
   * @returns {Promise<any>} operation result.
   */
  async request(op, args = {}, timeoutMs = 30000) {
    if (!this.connected) {
      throw new BridgeError('浏览器扩展未连接', { code: 'NOT_CONNECTED' })
    }
    const peer = this.peer
    const id = this.nextId++
    const message = JSON.stringify({ id, op, args })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BridgeError(`浏览器扩展响应超时（${op}，${timeoutMs}ms）`, { code: 'TIMEOUT' }))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, op })
      try {
        peer.send(message)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new BridgeError(`发送到浏览器扩展失败: ${error instanceof Error ? error.message : String(error)}`))
      }
    })
  }

  /**
   * Wait for the extension to connect.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether a peer connected in time.
   */
  async waitForConnection(timeoutMs) {
    if (this.connected) return true
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        unsubscribe()
        resolve(false)
      }, timeoutMs)
      const unsubscribe = this.on('connect', () => {
        clearTimeout(timer)
        unsubscribe()
        resolve(true)
      })
    })
  }

  /**
   * Adopt one newly connected peer, replacing any previous one.
   * @param {import('./ws-server.js').BridgePeer} peer live peer.
   */
  #attach(peer) {
    this.#dropPeer('浏览器扩展重新连接，旧连接已替换')
    this.peer = peer
    this.lastSeenAt = Date.now()
    peer.onMessage((text) => this.#onMessage(text))
    peer.onClose(() => {
      if (this.peer === peer) {
        this.peer = null
        this.peerInfo = null
        this.#rejectAll('浏览器扩展连接已断开', 'DISCONNECTED')
        this.#emit('disconnect', {})
      }
    })
    this.#startHeartbeat()
    this.#emit('connect', {})
  }

  /**
   * Drop the current peer.
   * @param {string} reason close reason.
   */
  #dropPeer(reason) {
    const peer = this.peer
    if (peer === null) return
    this.peer = null
    this.peerInfo = null
    try {
      peer.close(1000, reason)
    } catch {}
    this.#rejectAll(reason, 'DISCONNECTED')
  }

  /**
   * Reject every outstanding request.
   * @param {string} message failure detail.
   * @param {string} code failure code.
   */
  #rejectAll(message, code) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(new BridgeError(message, { code }))
    }
  }

  /**
   * Start the heartbeat loop.
   */
  #startHeartbeat() {
    if (this.heartbeat !== null) return
    this.heartbeat = setInterval(() => {
      if (!this.connected) return
      this.request('ping', {}, 6000)
        .then(() => {
          this.lastSeenAt = Date.now()
        })
        .catch(() => {
          this.#dropPeer('浏览器扩展心跳超时')
        })
    }, HEARTBEAT_MS)
  }

  /**
   * Handle one inbound frame from the extension.
   * @param {string} text raw JSON text.
   */
  #onMessage(text) {
    let message
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    if (message === null || typeof message !== 'object') return
    this.lastSeenAt = Date.now()
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.ok === false) {
        pending.reject(new BridgeError(
          String(message.error ?? `${pending.op} 失败`),
          { code: typeof message.code === 'string' ? message.code : 'EXTENSION_ERROR' },
        ))
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (typeof message.event !== 'string') return
    if (message.event === 'hello') {
      this.peerInfo = message.data !== null && typeof message.data === 'object' ? message.data : {}
      this.#emit('hello', this.peerInfo)
      return
    }
    this.#emit(message.event, message.data ?? {})
  }

  /** Stop the bridge and drop the peer. */
  async stop() {
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    this.#dropPeer('DSH 已停止浏览器桥')
    this.listeners.clear()
    const server = this.server
    this.server = null
    if (server !== null) await server.stop()
  }
}
