/**
 * Personal WeChat adapter over Tencent's official iLink Bot API
 * (`微信 ClawBot` / `ilinkai.weixin.qq.com`).
 *
 * Flow (mirrors the official OpenClaw plugin and Hermes' `weixin` platform):
 *  1. GET  /ilink/bot/get_bot_qrcode?bot_type=3        -> { qrcode, qrcode_img_content }
 *     The content is a `liteapp.weixin.qq.com` URL that the WeChat app opens;
 *     the bridge renders it as a QR code for the phone to scan.
 *  2. GET  /ilink/bot/get_qrcode_status?qrcode=...     -> long poll; on
 *     `status: "confirmed"` returns `bot_token` (and a regional `baseurl`).
 *  3. POST /ilink/bot/getupdates                       -> long poll for messages,
 *     cursor in `get_updates_buf`; answers with `ret`, `msgs`, new cursor.
 *  4. POST /ilink/bot/sendmessage                      -> reply; must echo the
 *     inbound `context_token`, and identify the bot with a Bearer token.
 *
 * Every request carries `AuthorizationType: ilink_bot_token` and a random
 * `X-WECHAT-UIN` (base64 of a random uint32 decimal string).
 */
import { randomBytes, randomUUID } from 'node:crypto'

/** Default iLink API origin. */
export const DEFAULT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'
/** Client channel marker the server expects. */
const CHANNEL_VERSION = '1.0.2'
/** QR endpoints. */
const QR_PATH = '/ilink/bot/get_bot_qrcode?bot_type=3'
const QR_STATUS_PATH = '/ilink/bot/get_qrcode_status'
/** Message endpoints. */
const UPDATES_PATH = '/ilink/bot/getupdates'
const SEND_PATH = '/ilink/bot/sendmessage'
/** The status endpoint long-polls; keep our own ceiling below a proxy timeout. */
const LOGIN_POLL_TIMEOUT_MS = 40000
/** getupdates holds the connection ~35s; allow a little more. */
const UPDATES_TIMEOUT_MS = 45000
const SEND_TIMEOUT_MS = 20000
/** Reconnect backoff for a broken message loop. */
const RECONNECT_BASE_MS = 2000
const RECONNECT_MAX_MS = 60000

/** Failure with a stable code for the settings page. */
class IlinkError extends Error {
  /**
   * @param code stable failure code.
   * @param message host-side detail.
   * @param cause underlying failure.
   */
  constructor(code, message, cause) {
    super(message === undefined ? code : message)
    this.name = 'IlinkError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

/** Base64 of a random uint32 decimal string, as required by iLink. */
function wechatUin() {
  const value = randomBytes(4).readUInt32BE(0)
  return Buffer.from(String(value), 'utf8').toString('base64')
}

/**
 * Build the headers every iLink request carries.
 * @param token bot token, omitted for the login endpoints.
 */
function buildHeaders(token) {
  const headers = {
    'content-type': 'application/json',
    authorizationtype: 'ilink_bot_token',
    'x-wechat-uin': wechatUin(),
  }
  if (typeof token === 'string' && token !== '') headers.authorization = `Bearer ${token}`
  return headers
}

/**
 * Perform one JSON request.
 * @param url absolute URL.
 * @param options method, body, token, timeout.
 * @returns parsed JSON object.
 */
async function requestJson(url, options = {}) {
  const method = options.method ?? 'GET'
  let response
  try {
    response = await fetch(url, {
      method,
      headers: buildHeaders(options.token),
      body: method === 'GET' ? undefined : JSON.stringify(options.body ?? {}),
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 20000),
    })
  } catch (error) {
    if (isTimeout(error)) throw new IlinkError('ilink/timeout', 'iLink 请求超时', error)
    throw new IlinkError('ilink/network', `无法连接微信 iLink 接口：${describe(error)}`, error)
  }
  let body = null
  try {
    body = await response.json()
  } catch (error) {
    throw new IlinkError('ilink/bad-json', `iLink 接口返回非 JSON（HTTP ${response.status}）`, error)
  }
  if (body === null || typeof body !== 'object') {
    throw new IlinkError('ilink/bad-json', 'iLink 接口返回了空响应')
  }
  return body
}

/**
 * Read one numeric result code (`ret` or `errcode`; 0 means success).
 * @param body response object.
 */
function resultCode(body) {
  if (typeof body.ret === 'number') return body.ret
  if (typeof body.errcode === 'number') return body.errcode
  return 0
}

/** Human-readable error text from an iLink response. */
function resultMessage(body) {
  if (typeof body.errmsg === 'string' && body.errmsg !== '') return body.errmsg
  if (typeof body.message === 'string' && body.message !== '') return body.message
  return '未知错误'
}

/**
 * Start a personal-WeChat QR login session.
 * @param options optional base URL override.
 * @returns session id and the URL that must be encoded into a QR code.
 */
export async function requestLoginQr(options = {}) {
  const baseUrl = options.baseUrl ?? DEFAULT_ILINK_BASE_URL
  const body = await requestJson(baseUrl + QR_PATH, { timeoutMs: 20000, signal: options.signal })
  const code = resultCode(body)
  if (code !== 0) throw new IlinkError('ilink/qr', `获取登录二维码失败（${code}：${resultMessage(body)}）`)
  const qrcode = typeof body.qrcode === 'string' ? body.qrcode : ''
  const qrContent = typeof body.qrcode_img_content === 'string' ? body.qrcode_img_content : ''
  if (qrcode === '' || qrContent === '') throw new IlinkError('ilink/qr', 'iLink 没有返回二维码内容')
  return { qrcode, qrUrl: qrContent, baseUrl }
}

/**
 * Poll one QR login session. The endpoint long-polls, so this resolves when the
 * state changes or the timeout elapses (timeout counts as still waiting).
 * @param qrcode session id.
 * @param options base URL override and poll timeout.
 * @returns normalized login state.
 */
export async function pollLoginStatus(qrcode, options = {}) {
  const baseUrl = options.baseUrl ?? DEFAULT_ILINK_BASE_URL
  const url = `${baseUrl}${QR_STATUS_PATH}?qrcode=${encodeURIComponent(qrcode)}`
  let body
  try {
    body = await requestJson(url, { timeoutMs: options.timeoutMs ?? LOGIN_POLL_TIMEOUT_MS, signal: options.signal })
  } catch (error) {
    if (isTimeout(error)) return { status: 'waiting', rawStatus: 'timeout' }
    throw error
  }
  const rawStatus = typeof body.status === 'string' ? body.status.toLowerCase() : ''
  if (rawStatus === 'confirmed') {
    const botToken = typeof body.bot_token === 'string' ? body.bot_token : (typeof body.botToken === 'string' ? body.botToken : '')
    if (botToken === '') return { status: 'failed', rawStatus, message: '扫码成功但没有返回 bot_token' }
    const base = typeof body.baseurl === 'string' && body.baseurl !== '' ? body.baseurl : baseUrl
    return { status: 'confirmed', rawStatus, botToken, baseUrl: base }
  }
  if (rawStatus === 'expired') return { status: 'expired', rawStatus }
  if (rawStatus === 'failed' || rawStatus === 'canceled' || rawStatus === 'cancelled') {
    return { status: 'failed', rawStatus, message: resultMessage(body) }
  }
  return { status: 'waiting', rawStatus: rawStatus === '' ? 'waiting' : rawStatus }
}

/**
 * Normalize one iLink `WeixinMessage` into the bridge's inbound shape.
 * @param raw one `msgs[]` entry.
 * @returns normalized message, or null when it is not an inbound text message.
 */
export function normalizeIlinkMessage(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const messageType = typeof raw.message_type === 'number' ? raw.message_type : Number(raw.message_type)
  if (messageType !== 1 && messageType !== undefined) return null
  const items = Array.isArray(raw.item_list) ? raw.item_list : []
  const texts = []
  for (const item of items) {
    if (item === null || typeof item !== 'object') continue
    const type = typeof item.type === 'number' ? item.type : Number(item.type)
    if (type !== 1) continue
    const textItem = item.text_item
    if (textItem !== null && typeof textItem === 'object' && typeof textItem.text === 'string') texts.push(textItem.text)
  }
  const content = texts.join('\n').trim()
  if (content === '') return null
  const from = typeof raw.from_user_id === 'string' ? raw.from_user_id : ''
  const groupId = typeof raw.group_id === 'string' ? raw.group_id : ''
  const contextToken = typeof raw.context_token === 'string' ? raw.context_token : ''
  const msgIdRaw = raw.message_id ?? raw.msg_id ?? raw.client_msg_id ?? raw.server_msg_id
  const msgId = typeof msgIdRaw === 'string' && msgIdRaw !== ''
    ? msgIdRaw
    : 'ilink-' + randomUUID()
  return {
    from: from === '' ? '微信用户' : from,
    to: typeof raw.to_user_id === 'string' ? raw.to_user_id : '',
    chatId: groupId !== '' ? groupId : from,
    chatType: groupId !== '' ? 'group' : 'single',
    msgType: 'text',
    content,
    msgId,
    contextToken,
    receivedAt: Date.now(),
  }
}

/**
 * Create the long-poll message loop for one logged-in bot.
 * @param options bot token, base URL and callbacks.
 * @returns client handle.
 */
export function createIlinkClient(options) {
  const token = options.token
  const baseUrl = options.baseUrl
  const onMessage = options.onMessage ?? (() => {})
  const onState = options.onState ?? (() => {})
  const log = options.log ?? (() => {})

  let running = false
  let state = 'idle'
  let controller = null
  let cursor = ''
  let connectedAt = null
  let lastEventAt = null
  let lastError = null
  let attempts = 0
  let received = 0
  let sent = 0
  let loopPromise = null

  /** Publish the current state. */
  const setState = () => {
    onState({
      state,
      connectedAt,
      lastEventAt,
      lastError,
      received,
      sent,
    })
  }

  /** Wait for a delay, cancellable by `stop()`. */
  const sleep = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    controller?.signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })

  /** One long-poll request for messages. */
  const pollOnce = async () => {
    const body = await requestJson(baseUrl + UPDATES_PATH, {
      method: 'POST',
      token,
      body: { get_updates_buf: cursor, base_info: { channel_version: CHANNEL_VERSION } },
      timeoutMs: UPDATES_TIMEOUT_MS,
      signal: controller.signal,
    })
    const code = resultCode(body)
    if (code !== 0) {
      const error = new IlinkError('ilink/getupdates', `收消息失败（${code}：${resultMessage(body)}）`)
      error.code2 = code
      throw error
    }
    attempts = 0
    if (state !== 'connected') {
      state = 'connected'
      connectedAt = Date.now()
      lastError = null
      setState()
      log('个人微信消息通道已连接')
    }
    if (typeof body.get_updates_buf === 'string' && body.get_updates_buf !== '') cursor = body.get_updates_buf
    const msgs = Array.isArray(body.msgs) ? body.msgs : []
    for (const raw of msgs) {
      const message = normalizeIlinkMessage(raw)
      if (message === null) continue
      received += 1
      lastEventAt = Date.now()
      try {
        onMessage(message)
      } catch (error) {
        log('处理微信消息出错：' + describe(error))
      }
    }
  }

  /** Message loop with reconnect backoff. */
  const loop = async () => {
    while (running) {
      try {
        await pollOnce()
      } catch (error) {
        if (!running) break
        if (isTimeout(error)) continue
        if (error instanceof IlinkError && (error.code2 === -14 || error.code2 === -3)) {
          lastError = `${error.message}（登录状态失效，需要重新扫码）`
          state = 'error'
          setState()
          log(lastError)
          break
        }
        attempts += 1
        lastError = describe(error)
        state = 'reconnecting'
        setState()
        log('收消息失败，准备重连：' + lastError)
        const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(attempts - 1, 5))
        await sleep(delay)
      }
    }
  }

  return {
    start() {
      if (running) return
      running = true
      controller = new AbortController()
      state = 'connecting'
      setState()
      loopPromise = loop()
    },
    stop() {
      if (!running) return
      running = false
      controller?.abort()
      controller = null
      state = 'idle'
      setState()
      void loopPromise?.catch(() => {})
      loopPromise = null
    },
    status() {
      return { state, connectedAt, lastEventAt, lastError, received, sent, attempts }
    },
    isConnected() {
      return state === 'connected'
    },
    /**
     * Reply to one conversation. `contextToken` comes from the inbound message.
     * @param toUserId recipient (`xxx@im.wechat`).
     * @param contextToken conversation token from the inbound message.
     * @param text plain text body.
     */
    async sendText(toUserId, contextToken, text) {
      const body = await requestJson(baseUrl + SEND_PATH, {
        method: 'POST',
        token,
        body: {
          msg: {
            to_user_id: toUserId,
            message_type: 2,
            message_state: 2,
            context_token: contextToken,
            item_list: [{ type: 1, text_item: { text } }],
          },
          base_info: { channel_version: CHANNEL_VERSION },
        },
        timeoutMs: SEND_TIMEOUT_MS,
      })
      const code = resultCode(body)
      if (code !== 0) throw new IlinkError('ilink/send', `发送失败（${code}：${resultMessage(body)}）`)
      sent += 1
      lastEventAt = Date.now()
      return { ok: true, ret: code }
    },
  }
}

/** Detect an abort/timeout error from fetch or our wrapper. */
function isTimeout(error) {
  if (error === null || typeof error !== 'object') return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
  return error instanceof IlinkError && error.code === 'ilink/timeout'
}

/** Describe an unknown failure for host diagnostics. */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}
