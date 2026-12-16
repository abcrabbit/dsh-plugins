/**
 * Minimal RFC 6455 WebSocket server for the local extension bridge.
 *
 * Only what the bridge needs: one text-message protocol, no extensions, no
 * subprotocols. The client is a Chrome extension service worker on loopback, so
 * security comes from the bind address, a bearer token in the URL, and an
 * `Origin: chrome-extension://…` check at upgrade time.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

/** Handshake GUID fixed by RFC 6455. */
const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
/** Subprotocol used by newer extensions to carry the bridge token out of the URL. */
const BRIDGE_SUBPROTOCOL = 'dsh-bridge.v1'

/** Frame opcodes used by this implementation. */
const OPCODE = {
  continuation: 0x0,
  text: 0x1,
  binary: 0x2,
  close: 0x8,
  ping: 0x9,
  pong: 0xa,
}

/** Largest frame payload accepted from a client. */
const DEFAULT_MAX_PAYLOAD = 32 * 1024 * 1024

/**
 * Constant-time string comparison that tolerates length differences.
 * @param {string} left first value.
 * @param {string} right second value.
 * @returns {boolean} whether they are equal.
 */
function safeEqual(left, right) {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) {
    // Still burn a comparison so the branch stays cheap and unconditional.
    timingSafeEqual(a, a)
    return false
  }
  return timingSafeEqual(a, b)
}

/**
 * Encode one unmasked server-to-client frame.
 * @param {number} opcode frame opcode.
 * @param {Buffer} payload frame payload.
 * @returns {Buffer} bytes to write.
 */
function encodeFrame(opcode, payload) {
  const length = payload.length
  /** @type {Buffer} */
  let header
  if (length < 126) {
    header = Buffer.alloc(2)
    header[1] = length
  } else if (length < 65536) {
    header = Buffer.alloc(4)
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  header[0] = 0x80 | opcode
  return Buffer.concat([header, payload])
}

/** One connected WebSocket client. */
export class BridgePeer {
  /**
   * @param {import('node:net').Socket} socket upgraded TCP socket.
   * @param {{ maxPayload?: number }} [options] frame limits.
   */
  constructor(socket, options = {}) {
    this.socket = socket
    this.maxPayload = options.maxPayload ?? DEFAULT_MAX_PAYLOAD
    this.closed = false
    /** @type {Buffer} */
    this.buffer = Buffer.alloc(0)
    /** @type {{ opcode: number, chunks: Buffer[] } | null} */
    this.fragments = null
    /** @type {Set<(text: string) => void>} */
    this.messageHandlers = new Set()
    /** @type {Set<() => void>} */
    this.closeHandlers = new Set()
    socket.on('data', (chunk) => this.#onData(chunk))
    socket.on('close', () => this.#finish())
    socket.on('end', () => this.#finish())
    socket.on('error', () => this.#finish())
  }

  /**
   * Subscribe to text messages.
   * @param {(text: string) => void} handler listener.
   * @returns {() => void} unsubscribe.
   */
  onMessage(handler) {
    this.messageHandlers.add(handler)
    return () => this.messageHandlers.delete(handler)
  }

  /**
   * Subscribe to closure.
   * @param {() => void} handler listener.
   * @returns {() => void} unsubscribe.
   */
  onClose(handler) {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  /**
   * Send one text message.
   * @param {string} text payload.
   */
  send(text) {
    if (this.closed) return
    try {
      this.socket.write(encodeFrame(OPCODE.text, Buffer.from(text, 'utf8')))
    } catch {
      this.#finish()
    }
  }

  /**
   * Send a close frame and end the socket.
   * @param {number} [code] close status code.
   * @param {string} [reason] close reason.
   */
  close(code = 1000, reason = '') {
    if (this.closed) return
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason))
    payload.writeUInt16BE(code, 0)
    payload.write(reason, 2)
    try {
      this.socket.write(encodeFrame(OPCODE.close, payload))
      this.socket.end()
    } catch {}
    this.#finish()
  }

  /** Mark the peer closed exactly once. */
  #finish() {
    if (this.closed) return
    this.closed = true
    this.buffer = Buffer.alloc(0)
    this.fragments = null
    for (const handler of [...this.closeHandlers]) {
      try {
        handler()
      } catch {}
    }
    this.closeHandlers.clear()
    this.messageHandlers.clear()
  }

  /**
   * Consume inbound bytes and dispatch complete frames.
   * @param {Buffer} chunk newly received bytes.
   */
  #onData(chunk) {
    if (this.closed) return
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 2) {
      const first = this.buffer[0]
      const second = this.buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < offset + 2) return
        length = this.buffer.readUInt16BE(offset)
        offset += 2
      } else if (length === 127) {
        if (this.buffer.length < offset + 8) return
        const big = this.buffer.readBigUInt64BE(offset)
        if (big > BigInt(this.maxPayload)) {
          this.close(1009, 'frame too large')
          return
        }
        length = Number(big)
        offset += 8
      }
      if (length > this.maxPayload) {
        this.close(1009, 'frame too large')
        return
      }
      const maskOffset = offset
      if (masked) offset += 4
      if (this.buffer.length < offset + length) return
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length))
      if (masked) {
        const mask = this.buffer.subarray(maskOffset, maskOffset + 4)
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index & 3]
        }
      }
      this.buffer = this.buffer.subarray(offset + length)
      this.#onFrame(fin, opcode, payload)
    }
  }

  /**
   * Act on one complete frame.
   * @param {boolean} fin whether this frame ends the message.
   * @param {number} opcode frame opcode.
   * @param {Buffer} payload frame payload.
   */
  #onFrame(fin, opcode, payload) {
    if (opcode === OPCODE.close) {
      this.close(1000)
      return
    }
    if (opcode === OPCODE.ping) {
      try {
        this.socket.write(encodeFrame(OPCODE.pong, payload))
      } catch {}
      return
    }
    if (opcode === OPCODE.pong) return
    if (opcode === OPCODE.continuation) {
      if (this.fragments === null) return
      this.fragments.chunks.push(payload)
      if (!fin) return
      const message = Buffer.concat(this.fragments.chunks)
      const messageOpcode = this.fragments.opcode
      this.fragments = null
      this.#deliver(messageOpcode, message)
      return
    }
    if (opcode === OPCODE.text || opcode === OPCODE.binary) {
      if (!fin) {
        this.fragments = { opcode, chunks: [payload] }
        return
      }
      this.#deliver(opcode, payload)
    }
  }

  /**
   * Deliver one complete data message to listeners.
   * @param {number} opcode message opcode.
   * @param {Buffer} payload message bytes.
   */
  #deliver(opcode, payload) {
    if (opcode !== OPCODE.text) return
    const text = payload.toString('utf8')
    for (const handler of [...this.messageHandlers]) {
      try {
        handler(text)
      } catch {}
    }
  }
}

/** Loopback WebSocket server that authenticates the extension. */
export class WsBridgeServer {
  /**
   * @param {{ port: number, token: string, host?: string, path?: string, verifyOrigin?: boolean }} options server identity.
   */
  constructor(options) {
    this.port = options.port
    this.token = options.token
    this.host = options.host ?? '127.0.0.1'
    this.path = options.path ?? '/bridge'
    this.verifyOrigin = options.verifyOrigin !== false
    /** @type {((peer: BridgePeer) => void) | null} */
    this.connectionHandler = null
    /** @type {import('node:http').Server | null} */
    this.server = null
  }

  /**
   * Start listening.
   * @returns {Promise<{ port: number }>} bound endpoint.
   */
  async start() {
    if (this.server !== null) return { port: this.port }
    const server = createServer((request, response) => {
      const healthUrl = new URL(request.url ?? '/', `http://${this.host}`)
      if (request.method === 'GET' && healthUrl.pathname === '/health') {
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        })
        response.end('{"ok":true}\n')
        return
      }
      response.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('WebSocket upgrade required\n')
    })
    server.on('upgrade', (request, socket, head) => this.#handleUpgrade(request, socket, head))
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        resolve(undefined)
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(this.port, this.host)
    })
    server.on('error', () => {})
    this.server = server
    const address = server.address()
    if (address !== null && typeof address === 'object') this.port = address.port
    return { port: this.port }
  }

  /**
   * Stop listening and drop the current peer.
   * @returns {Promise<void>} resolves after close.
   */
  async stop() {
    if (this.server === null) return
    const server = this.server
    this.server = null
    await new Promise((resolve) => {
      server.close(() => resolve(undefined))
      setTimeout(resolve, 1000)
    })
  }

  /**
   * Accept one authenticated upgrade.
   * @param {import('node:http').IncomingMessage} request upgrade request.
   * @param {import('node:stream').Duplex} socket raw socket.
   * @param {Buffer} head first bytes after the handshake.
   */
  #handleUpgrade(request, socket, head) {
    const reject = (status, message) => {
      try {
        socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      } catch {}
      socket.destroy()
    }
    let url
    try {
      url = new URL(request.url ?? '/', `http://${this.host}`)
    } catch {
      reject(400, 'Bad Request')
      return
    }
    if (url.pathname !== this.path) {
      reject(404, 'Not Found')
      return
    }
    // Newer extensions send the token as a WebSocket subprotocol instead of a
    // query parameter, so a failed connection never prints the token in the
    // Chrome extension error log. The query form stays accepted for old builds.
    const offeredProtocols = String(request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value !== '')
    const urlToken = url.searchParams.get('token') ?? ''
    const protocolToken = offeredProtocols.includes(this.token) ? this.token : ''
    const token = urlToken !== '' ? urlToken : protocolToken
    if (!safeEqual(token, this.token)) {
      reject(401, 'Unauthorized')
      return
    }
    const selectedProtocol = offeredProtocols.includes(BRIDGE_SUBPROTOCOL)
      ? BRIDGE_SUBPROTOCOL
      : offeredProtocols.includes(this.token) ? this.token : ''
    if (this.verifyOrigin) {
      const origin = String(request.headers.origin ?? '')
      if (!origin.startsWith('chrome-extension://')) {
        reject(403, 'Forbidden')
        return
      }
    }
    const key = request.headers['sec-websocket-key']
    if (typeof key !== 'string' || key === '') {
      reject(400, 'Bad Request')
      return
    }
    const accept = createHash('sha1').update(`${key}${HANDSHAKE_GUID}`).digest('base64')
    const responseHeaders = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
      ]
      .concat(selectedProtocol === '' ? [] : [`Sec-WebSocket-Protocol: ${selectedProtocol}`])
      .concat(['', ''])
    try {
      socket.write([
        ...responseHeaders,
      ].join('\r\n'))
    } catch {
      socket.destroy()
      return
    }
    if (head.length > 0) socket.unshift(head)
    const peer = new BridgePeer(socket)
    this.connectionHandler?.(peer)
  }
}
