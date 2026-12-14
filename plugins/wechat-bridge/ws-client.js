/**
 * Minimal RFC 6455 WebSocket client built on Node's `https`/`http` upgrade.
 *
 * Why not the global WebSocket? In this Electron runtime (Node 24 / undici 7)
 * the built-in WebSocket fails every handshake — including a public echo server
 * — with a `TypeError` inside undici's `processResponse`. The WeCom long
 * connection therefore kept closing with code 1006. A hand-written client over
 * `node:tls` avoids that broken path and works against the real endpoint.
 *
 * Supported: text frames, masked client frames, unfragmented and fragmented
 * server frames, ping/pong, close handshake. No extensions, no binary API.
 */
import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

/** RFC 6455 handshake GUID. */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
/** Largest frame payload this client accepts. */
const MAX_PAYLOAD = 8 * 1024 * 1024

/**
 * Open one WebSocket connection.
 * @param url absolute ws:// or wss:// URL.
 * @param options optional extra headers and connect timeout.
 * @returns small event-based socket wrapper.
 */
export function createRawWebSocket(url, options = {}) {
  const target = new URL(url)
  const secure = target.protocol === 'wss:'
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') {
    throw new Error('元协议不是 ws:// 或 wss://')
  }
  const hostname = target.hostname
  const port = target.port === '' ? (secure ? 443 : 80) : Number(target.port)
  const path = (target.pathname === '' ? '/' : target.pathname) + target.search
  const key = randomBytes(16).toString('base64')
  const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64')

  const handlers = new Map()
  const state = {
    socket: null,
    open: false,
    closed: false,
    buffer: Buffer.alloc(0),
    fragments: [],
    fragmentOpcode: 0,
    lastError: null,
  }

  /** Dispatch one event to its listeners. */
  const emit = (name, payload) => {
    const list = handlers.get(name)
    if (list === undefined) return
    for (const handler of list) {
      try {
        handler(payload)
      } catch {
        // A listener failure must not break the frame loop.
      }
    }
  }

  /** Mark the connection closed exactly once. */
  const finalize = (error) => {
    if (state.closed) return
    state.closed = true
    state.open = false
    if (error !== undefined) state.lastError = error
    emit('close', { code: 1006, reason: error === undefined ? '' : error.message })
  }

  /** Encode one masked client frame. */
  const encodeFrame = (opcode, payload) => {
    const mask = randomBytes(4)
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.alloc(2)
      header[1] = 0x80 | length
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[1] = 0x80 | 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    header[0] = 0x80 | opcode
    const masked = Buffer.alloc(length)
    for (let index = 0; index < length; index += 1) masked[index] = payload[index] ^ mask[index % 4]
    return Buffer.concat([header, mask, masked])
  }

  /** Send one frame when the socket is writable. */
  const writeFrame = (opcode, payload) => {
    if (state.socket === null || state.closed) return false
    try {
      state.socket.write(encodeFrame(opcode, payload))
      return true
    } catch (error) {
      finalize(error instanceof Error ? error : new Error(String(error)))
      return false
    }
  }

  /** Consume every complete frame currently buffered. */
  const drain = () => {
    for (;;) {
      if (state.buffer.length < 2) return
      const first = state.buffer[0]
      const second = state.buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      let length = second & 0x7f
      const masked = (second & 0x80) !== 0
      let offset = 2
      if (length === 126) {
        if (state.buffer.length < 4) return
        length = state.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (state.buffer.length < 10) return
        length = Number(state.buffer.readBigUInt64BE(2))
        offset = 10
      }
      if (length > MAX_PAYLOAD) {
        finalize(new Error('服务端帧过大'))
        return
      }
      let mask = null
      if (masked) {
        if (state.buffer.length < offset + 4) return
        mask = state.buffer.subarray(offset, offset + 4)
        offset += 4
      }
      if (state.buffer.length < offset + length) return
      let payload = Buffer.from(state.buffer.subarray(offset, offset + length))
      state.buffer = state.buffer.subarray(offset + length)
      if (mask !== null) {
        for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4]
      }
      handleFrame(fin, opcode, payload)
      if (state.closed) return
    }
  }

  /** Route one complete frame. */
  const handleFrame = (fin, opcode, payload) => {
    if (opcode === 0x8) {
      // Close: echo it, then drop the socket.
      writeFrame(0x8, payload.subarray(0, 2))
      state.socket?.end()
      finalize()
      return
    }
    if (opcode === 0x9) {
      writeFrame(0xa, payload)
      return
    }
    if (opcode === 0xa) return
    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        state.fragments = [payload]
        state.fragmentOpcode = opcode
        return
      }
      deliver(opcode, payload)
      return
    }
    if (opcode === 0x0) {
      state.fragments.push(payload)
      if (!fin) return
      const combined = Buffer.concat(state.fragments)
      const original = state.fragmentOpcode
      state.fragments = []
      state.fragmentOpcode = 0
      deliver(original === 0 ? 0x1 : original, combined)
      return
    }
    // Unknown opcode: ignore.
  }

  /** Emit one assembled text/binary message. */
  const deliver = (opcode, payload) => {
    if (opcode === 0x2) return // binary is not used by this integration
    emit('message', payload.toString('utf8'))
  }

  const requestFn = secure ? httpsRequest : httpRequest
  let request
  try {
    request = requestFn({
      hostname,
      port,
      path,
      method: 'GET',
      timeout: options.connectTimeoutMs ?? 15000,
      headers: {
        Host: port === (secure ? 443 : 80) ? hostname : `${hostname}:${port}`,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        'User-Agent': 'DSH-WeChat-Bridge/0.1',
        ...(options.headers ?? {}),
      },
    })
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }

  request.on('upgrade', (response, socket, head) => {
    if (response.statusCode !== 101) {
      socket.destroy()
      finalize(new Error(`握手失败（HTTP ${response.statusCode}）`))
      emit('error', new Error(`握手失败（HTTP ${response.statusCode}）`))
      return
    }
    if (response.headers['sec-websocket-accept'] !== expectedAccept) {
      socket.destroy()
      finalize(new Error('握手校验失败（Sec-WebSocket-Accept 不匹配）'))
      emit('error', new Error('握手校验失败（Sec-WebSocket-Accept 不匹配）'))
      return
    }
    state.socket = socket
    state.open = true
    socket.setNoDelay(true)
    socket.on('data', (chunk) => {
      state.buffer = Buffer.concat([state.buffer, chunk])
      drain()
    })
    socket.on('close', () => finalize())
    socket.on('error', (error) => {
      finalize(error)
      emit('error', error)
    })
    emit('open', { protocol: response.headers['sec-websocket-protocol'] })
    if (head.length > 0) {
      state.buffer = Buffer.concat([state.buffer, head])
      drain()
    }
  })

  request.on('response', (response) => {
    response.resume()
    const error = new Error(`服务端拒绝了 WebSocket 升级（HTTP ${response.statusCode}）`)
    finalize(error)
    emit('error', error)
  })
  request.on('timeout', () => {
    request.destroy(new Error('WebSocket 连接超时'))
  })
  request.on('error', (error) => {
    finalize(error)
    emit('error', error)
  })
  request.end()

  return {
    /** Subscribe to 'open' | 'message' | 'error' | 'close'. */
    on(name, handler) {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {
        const current = handlers.get(name) ?? []
        handlers.set(name, current.filter((item) => item !== handler))
      }
    },
    /** Send one text frame. */
    send(text) {
      return writeFrame(0x1, Buffer.from(String(text), 'utf8'))
    },
    /** Close gracefully. */
    close(code = 1000, reason = '') {
      if (state.closed) return
      const payload = Buffer.alloc(2 + Buffer.byteLength(reason, 'utf8'))
      payload.writeUInt16BE(code, 0)
      payload.write(reason, 2, 'utf8')
      writeFrame(0x8, payload)
      try {
        state.socket?.end()
      } catch {
        // ignore
      }
      // A server that does not answer the close frame must not leak a socket.
      setTimeout(() => finalize(), 1000)
    },
    isOpen() {
      return state.open === true && state.closed !== true
    },
    lastError() {
      return state.lastError
    },
  }
}
