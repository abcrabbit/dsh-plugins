/**
 * Enterprise WeChat smart-robot long-connection (WebSocket) client.
 *
 * Official protocol (developer.work.weixin.qq.com/document/path/101463):
 *  - connect to wss://openws.work.weixin.qq.com
 *  - send `aibot_subscribe` with bot_id + secret; `errcode: 0` means ready
 *  - receive `aibot_msg_callback` / `aibot_event_callback` frames
 *  - answer with `aibot_respond_msg` / `aibot_respond_welcome_msg`, echoing the
 *    callback's `headers.req_id`
 *  - keep the connection alive with `ping` roughly every 30 seconds
 *  - one connection per bot: a newer subscription kicks the older one and the
 *    older socket receives a `disconnected_event`
 *
 * The client owns reconnection, heartbeats and frame correlation; the caller
 * owns what to do with messages. Node's global WebSocket (Node 22+) is used, so
 * the plugin declares no third-party dependency.
 */
import { randomUUID } from 'node:crypto'
import { createRawWebSocket } from './ws-client.js'

/** Default endpoint from the official documentation. */
export const DEFAULT_LONG_LINK_URL = 'wss://openws.work.weixin.qq.com'
/** Server expects a heartbeat about every 30 seconds. */
const PING_INTERVAL_MS = 30000
/** How long one subscribe attempt may take before the socket is recycled. */
const SUBSCRIBE_TIMEOUT_MS = 10000
/** Backoff for reconnects after a failed or dropped connection. */
const RECONNECT_BASE_MS = 2000
const RECONNECT_MAX_MS = 60000

/**
 * Create one long-connection client. Call `start()` to connect and `stop()` to
 * tear it down; both are idempotent.
 * @param options bot credentials and callbacks.
 */
export function createLonglinkClient(options) {
  const wsUrl = options.wsUrl
  const botId = options.botId
  const secret = options.secret
  const onMessage = options.onMessage ?? (() => {})
  const onEvent = options.onEvent ?? (() => {})
  const onState = options.onState ?? (() => {})
  const log = options.log ?? (() => {})

  /** Whether the caller wants a connection right now. */
  let running = false
  /** Current socket, if any. */
  let socket = null
  /** Lifecycle state reported to the settings page. */
  let state = 'idle'
  /** Consecutive failed connection attempts, reset on a successful subscribe. */
  let attempts = 0
  /** True after the server reported that another connection replaced us. */
  let kicked = false
  /** Epoch of the last successful subscribe, if connected. */
  let connectedAt = null
  /** Last failure text, kept for the settings page. */
  let lastError = null
  /** Last callback/event arrival, for the settings page. */
  let lastEventAt = null
  /** Frame counts, handy for diagnostics. */
  let receivedFrames = 0
  let sentFrames = 0

  let retryTimer = null
  let pingTimer = null
  let subscribeTimer = null
  /** req_id of the in-flight subscribe request. */
  let subscribeReqId = null

  /**
   * Publish the current state to the caller.
   * @param next lifecycle state.
   * @param detail optional structured detail for the settings page.
   */
  const setState = (next, detail) => {
    state = next
    onState({
      state,
      connectedAt,
      attempts,
      kicked,
      lastError,
      lastEventAt,
      receivedFrames,
      sentFrames,
      wsUrl,
      botId,
      detail,
    })
  }

  /** Clear every timer owned by this client. */
  const clearTimers = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (pingTimer !== null) {
      clearInterval(pingTimer)
      pingTimer = null
    }
    if (subscribeTimer !== null) {
      clearTimeout(subscribeTimer)
      subscribeTimer = null
    }
  }

  /** Close the socket without treating it as a reconnectable failure. */
  const closeSocket = () => {
    const current = socket
    socket = null
    clearTimers()
    if (current !== null) {
      try {
        current.close()
      } catch {
        // A dead socket needs no further cleanup.
      }
    }
  }

  /**
   * Send one protocol frame.
   * @param payload JSON-serializable frame.
   * @returns whether it was handed to an open socket.
   */
  const send = (payload) => {
    if (socket === null || socket.isOpen() !== true) return false
    try {
      socket.send(JSON.stringify(payload))
      sentFrames += 1
      return true
    } catch (error) {
      lastError = '发送失败：' + describe(error)
      return false
    }
  }

  /** Schedule the next connection attempt with exponential backoff. */
  const scheduleReconnect = () => {
    if (!running || kicked) return
    attempts += 1
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(attempts - 1, 5))
    setState('reconnecting', { retryInMs: delay })
    retryTimer = setTimeout(() => {
      retryTimer = null
      open()
    }, delay)
  }

  /** Start the 30-second heartbeat once subscribed. */
  const startPing = () => {
    if (pingTimer !== null) clearInterval(pingTimer)
    pingTimer = setInterval(() => {
      if (send({ cmd: 'ping', headers: { req_id: 'ping-' + randomUUID() } }) !== true) {
        lastError = '心跳发送失败，准备重连'
        closeSocket()
        scheduleReconnect()
      }
    }, PING_INTERVAL_MS)
  }

  /** Send the subscription request after the socket opens. */
  const sendSubscribe = () => {
    subscribeReqId = 'sub-' + randomUUID()
    if (send({ cmd: 'aibot_subscribe', headers: { req_id: subscribeReqId }, body: { bot_id: botId, secret } }) !== true) {
      lastError = '订阅请求无法发送'
      closeSocket()
      scheduleReconnect()
      return
    }
    subscribeTimer = setTimeout(() => {
      subscribeTimer = null
      lastError = '订阅超时（10 秒内没有收到企业微信回执）'
      closeSocket()
      scheduleReconnect()
    }, SUBSCRIBE_TIMEOUT_MS)
  }

  /**
   * Handle one inbound text frame.
   * @param raw raw frame data.
   */
  const handleFrame = (raw) => {
    let frame = null
    try {
      frame = typeof raw === 'string' ? JSON.parse(raw) : null
    } catch {
      frame = null
    }
    if (frame === null || typeof frame !== 'object') {
      log('收到无法解析的长连接帧')
      return
    }
    receivedFrames += 1
    const reqId = frame.headers !== null && typeof frame.headers === 'object' ? frame.headers.req_id : undefined

    // Subscribe response: correlate on the request id we generated.
    if (subscribeReqId !== null && reqId === subscribeReqId) {
      subscribeReqId = null
      if (subscribeTimer !== null) {
        clearTimeout(subscribeTimer)
        subscribeTimer = null
      }
      if (frame.errcode === 0) {
        attempts = 0
        kicked = false
        lastError = null
        connectedAt = Date.now()
        setState('connected')
        startPing()
        log('长连接订阅成功')
      } else {
        lastError = `订阅被拒绝（errcode ${frame.errcode}${typeof frame.errmsg === 'string' ? '：' + frame.errmsg : ''}）`
        log(lastError)
        closeSocket()
        scheduleReconnect()
      }
      return
    }

    if (frame.cmd === 'aibot_msg_callback' && frame.body !== null && typeof frame.body === 'object') {
      lastEventAt = Date.now()
      try {
        onMessage({ body: frame.body, reqId: typeof reqId === 'string' ? reqId : '' })
      } catch (error) {
        log('处理消息回调出错：' + describe(error))
      }
      return
    }

    if (frame.cmd === 'aibot_event_callback' && frame.body !== null && typeof frame.body === 'object') {
      lastEventAt = Date.now()
      const eventType = frame.body.event !== null && typeof frame.body.event === 'object' ? frame.body.event.eventtype : undefined
      if (eventType === 'disconnected_event') {
        kicked = true
        lastError = '当前连接已被新连接替换（同一机器人只允许一条长连接）'
        log(lastError)
        setState('kicked')
        closeSocket()
        return
      }
      try {
        onEvent({ body: frame.body, reqId: typeof reqId === 'string' ? reqId : '', eventType })
      } catch (error) {
        log('处理事件回调用错：' + describe(error))
      }
      return
    }

    // Responses to ping/reply commands: only surface failures.
    if (typeof frame.errcode === 'number' && frame.errcode !== 0) {
      log(`长连接命令 ${frame.cmd ?? reqId ?? ''} 返回 errcode ${frame.errcode}${typeof frame.errmsg === 'string' ? '：' + frame.errmsg : ''}`)
    }
  }

  /** Open one socket and wire its handlers. */
  const open = () => {
    if (!running) return
    clearTimers()
    kicked = false
    setState('connecting')
    let connection
    try {
      connection = createRawWebSocket(wsUrl)
    } catch (error) {
      lastError = '无法创建 WebSocket：' + describe(error)
      setState('error')
      scheduleReconnect()
      return
    }
    socket = connection
    connection.on('open', () => {
      if (socket !== connection) return
      setState('subscribing')
      sendSubscribe()
    })
    connection.on('message', (text) => {
      if (socket !== connection) return
      handleFrame(text)
    })
    connection.on('error', (error) => {
      if (socket !== connection) return
      lastError = 'WebSocket 连接出错：' + describe(error)
      log(lastError)
    })
    connection.on('close', () => {
      if (socket !== connection) return
      socket = null
      clearTimers()
      if (!running) {
        setState('idle')
        return
      }
      if (kicked) {
        setState('kicked')
        return
      }
      lastError = lastError ?? '长连接已断开'
      scheduleReconnect()
    })
  }

  /**
   * Answer one callback with `aibot_respond_msg`.
   * @param reqId callback request id to echo.
   * @param body message body (text/markdown/stream/template_card...).
   */
  const reply = (reqId, body) => send({ cmd: 'aibot_respond_msg', headers: { req_id: reqId }, body })

  /**
   * Answer an `enter_chat` event with a welcome message.
   * @param reqId event request id to echo.
   * @param body message body.
   */
  const replyWelcome = (reqId, body) => send({ cmd: 'aibot_respond_welcome_msg', headers: { req_id: reqId }, body })

  /**
   * Push one proactive message (`aibot_send_msg`). The user must have messaged
   * the bot before the conversation can be pushed to.
   * @param chatId user id (direct) or group chat id.
   * @param chatType 1 direct, 2 group.
   * @param body message body.
   */
  const sendProactive = (chatId, chatType, body) => send({
    cmd: 'aibot_send_msg',
    headers: { req_id: 'send-' + randomUUID() },
    body: { chatid: chatId, chat_type: chatType, ...body },
  })

  return {
    start() {
      if (running) return
      running = true
      kicked = false
      attempts = 0
      lastError = null
      open()
    },
    stop() {
      running = false
      kicked = false
      connectedAt = null
      closeSocket()
      setState('idle')
    },
    status() {
      return {
        state,
        connectedAt,
        attempts,
        kicked,
        lastError,
        lastEventAt,
        receivedFrames,
        sentFrames,
        wsUrl,
        botId,
      }
    },
    isConnected() {
      return state === 'connected'
    },
    reply,
    replyWelcome,
    sendProactive,
  }
}

/** Describe an unknown failure for host diagnostics. */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}
