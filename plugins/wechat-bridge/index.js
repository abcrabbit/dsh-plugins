/**
 * Host half of the WeChat bridge bundle.
 *
 * Two directions:
 *  - Outbound: `wechat_send` posts a text or markdown message to an Enterprise
 *    WeChat (WeCom) group-robot webhook.
 *  - Inbound: an optional loopback HTTP listener accepts WeCom encrypted
 *    callbacks (Token + EncodingAESKey, the 智能机器人 / 自建应用 scheme) and a
 *    plain JSON hook for local testing. Received messages are kept in a bounded
 *    inbox that `wechat_inbox` exposes, and can be forwarded into a DSH Session
 *    through the Host `sessionController` service.
 *
 * The settings page is rendered by `client.js`; both halves talk over the
 * authenticated exact routes under `/dsh-wechat`.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLonglinkClient, DEFAULT_LONG_LINK_URL } from './longlink.js'
import { queryQrResult, requestQrCode } from './wecom-qr.js'
import { createIlinkClient, DEFAULT_ILINK_BASE_URL, pollLoginStatus, requestLoginQr } from './ilink.js'

/** Stable plugin name used in diagnostics. */
const PLUGIN_NAME = 'wechat-bridge'

/** Host services this plugin cannot work without. */
export const inject = ['tools', 'webServer']

/** Group-robot endpoint prefix. */
const ROBOT_ENDPOINT = 'https://qyapi.weixin.qq.com/cgi-bin/webhook'
/**
 * WeCom limits: text is documented at 2048 bytes and markdown at 4096, but
 * multiple community reports show markdown rejected above ~2048 bytes, so the
 * bridge clamps both conservatively.
 */
const MAX_TEXT_BYTES = 2048
const MAX_MARKDOWN_BYTES = 2048
/** One long-connection answer is capped below the 20480-byte smart-robot limit. */
const MAX_LONG_REPLY_BYTES = 18000
/** A scan session stays valid for five minutes. */
const QR_SESSION_TIMEOUT_MS = 5 * 60 * 1000
/** One long answer is split into at most this many group-robot messages. */
const MAX_REPLY_CHUNKS = 3
/** Request bodies accepted by the plugin's own routes and by the callback hook. */
const MAX_BODY_BYTES = 262144
/** How many received messages and typed events are retained in memory. */
const MAX_INBOX = 200
const MAX_EVENTS = 200
/** One forwarded WeChat message may run one model turn for at most this long. */
const TURN_TIMEOUT_MS = 180000
/** A WeChat chat reuses its DSH Session for this long before a new one is created. */
const SESSION_REUSE_MS = 2 * 60 * 60 * 1000
/** Outbound HTTP timeout for one webhook call. */
const SEND_TIMEOUT_MS = 15000

/** The package root, used for the plugin-private data directory. */
const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(PACKAGE_DIR, 'data')
const CONFIG_PATH = join(DATA_DIR, 'config.json')
const EVENT_LOG_PATH = join(DATA_DIR, 'events.jsonl')
/** Persisted copy of the recent inbound messages, so a reload keeps them. */
const INBOX_PATH = join(DATA_DIR, 'inbox.json')
/** Authenticated page routes owned by this plugin. */
const ROUTE_BASE = '/dsh-wechat'

/** Defaults for every stored field; a missing or invalid file falls back to these. */
const DEFAULT_CONFIG = {
  version: 1,
  webhook: {
    key: '',
    defaultAtMobiles: [],
    defaultAtAll: false,
  },
  inbound: {
    enabled: false,
    /** Inbound transport: URL callback (`callback`), smart-robot long link (`longlink`), or personal WeChat iLink (`weixin`). */
    mode: 'callback',
    host: '127.0.0.1',
    port: 8787,
    path: '/wecom',
    publicUrl: '',
    token: '',
    encodingAESKey: '',
    receiveId: '',
    plainHookSecret: '',
    longlink: {
      botId: '',
      secret: '',
      wsUrl: DEFAULT_LONG_LINK_URL,
    },
    weixin: {
      enabled: false,
      botToken: '',
      baseUrl: DEFAULT_ILINK_BASE_URL,
    },
    autoForward: false,
    workspacePath: '',
    ackOnReceive: false,
    replyViaResponseUrl: true,
    reuseSessionMinutes: 120,
  },
}

/** Failure with a stable code so the settings page can localize it. */
class BridgeError extends Error {
  /**
   * @param code stable failure code.
   * @param message host-side detail.
   * @param cause underlying failure.
   */
  constructor(code, message, cause) {
    super(message === undefined ? code : message)
    this.name = 'BridgeError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * Register the bridge for as long as this plugin stays mounted.
 * @param ctx Host plugin context.
 */
export function apply(ctx) {
  mkdirSync(DATA_DIR, { recursive: true })

  /** Live settings; every mutation goes through `replaceSettings`. */
  let settings = loadConfig()
  /** In-memory received messages, oldest first, restored from the last run. */
  const inbox = loadInbox()
  /** In-memory typed events, newest first. */
  const events = []
  /** Per-chat session bookkeeping for the auto-forward path. */
  const sessions = new Map()
  /** Most recent long-connection conversation, used by proactive pushes. */
  let lastChat = null
  /** Serial queue that keeps forwarded turns from overlapping. */
  let forwardQueue = Promise.resolve()
  /** Current callback listener, when running. */
  let listener = null
  /** Listener bookkeeping exposed to the settings page. */
  const listenerState = {
    running: false,
    host: '',
    port: 0,
    path: '',
    error: null,
    startedAt: null,
    warning: null,
  }
  /** Long-connection client handle, when the bridge uses that inbound mode. */
  let longlink = null
  /** Pending "scan to create smart robot" session, if the page started one. */
  let pendingQr = null
  /** Long-connection bookkeeping exposed to the settings page. */
  const longlinkState = {
    state: 'idle',
    connectedAt: null,
    attempts: 0,
    kicked: false,
    lastError: null,
    lastEventAt: null,
    receivedFrames: 0,
    sentFrames: 0,
    wsUrl: '',
    botId: '',
  }
  /** Personal-WeChat iLink client handle, when the bridge uses that mode. */
  let weixin = null
  /** Pending personal-WeChat QR login session, if any. */
  let weixinLogin = null
  /** Abort controller for the login long-poll loop. */
  let weixinLoginController = null
  /** Personal-WeChat bookkeeping exposed to the settings page. */
  const weixinState = {
    state: 'idle',
    connectedAt: null,
    lastEventAt: null,
    lastError: null,
    received: 0,
    sent: 0,
    attempts: 0,
    baseUrl: '',
  }
  /** Counters for the status card. */
  const counters = {
    received: 0,
    duplicates: 0,
    forwarded: 0,
    replies: 0,
    sent: 0,
    sendFailed: 0,
    logged: 0,
    rejected: 0,
    responseUrlReplies: 0,
  }
  /** Diagnostics from the last failing operation. */
  let lastError = null
  /** Diagnostics from the last outbound send. */
  let lastSend = null

  /**
   * Record one typed plugin event for the status card and the JSONL log.
   * @param type stable event kind.
   * @param detail JSON-serializable detail.
   */
  const record = (type, detail) => {
    const entry = { time: Date.now(), type, detail }
    events.unshift(entry)
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS
    try {
      appendFileSync(EVENT_LOG_PATH, JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      // The log is diagnostics only; a full disk must not break delivery.
    }
  }

  const recordError = (where, error) => {
    const message = describe(error)
    lastError = { where, message, code: error instanceof BridgeError ? error.code : 'internal', time: Date.now() }
    record('error', { where, message })
  }

  // ---- outbound ---------------------------------------------------------

  /**
   * Send one already-shaped robot payload.
   * @param payload robot JSON body.
   * @returns stable result summary.
   */
  const sendPayload = async (payload) => {
    const key = settings.webhook.key.trim()
    const started = Date.now()
    if (key === '') {
      // No group robot key: deliver through a live long connection or the
      // personal-WeChat channel, to the most recent conversation.
      const payloadText = extractPayloadText(payload)
      if (lastChat !== null && payloadText !== '') {
        if (lastChat.kind === 'longlink' && longlink !== null && longlink.isConnected()) {
          if (longlink.sendProactive(lastChat.chatId, lastChat.chatType, payload) === true) {
            counters.sent += 1
            lastSend = { ok: true, mode: 'longlink', time: started }
            record('sent', { mode: 'longlink', bytes: JSON.stringify(payload).length })
            return { ok: true, mode: 'longlink' }
          }
        } else if (lastChat.kind === 'weixin' && weixin !== null && weixin.isConnected()) {
          try {
            await weixin.sendText(lastChat.toUserId, lastChat.contextToken, payloadText)
            counters.sent += 1
            lastSend = { ok: true, mode: 'weixin', time: started }
            record('sent', { mode: 'weixin', bytes: Buffer.byteLength(payloadText, 'utf8') })
            return { ok: true, mode: 'weixin' }
          } catch (error) {
            recordError('weixin send', error)
          }
        }
      }
      counters.logged += 1
      lastSend = { ok: true, mode: 'logged', time: started, note: '未配置 Webhook key，消息只写入本地日志' }
      record('sent', { mode: 'logged', payload })
      return { ok: true, mode: 'logged', note: lastSend.note }
    }
    let response
    try {
      response = await fetch(`${ROBOT_ENDPOINT}/send?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
    } catch (error) {
      counters.sendFailed += 1
      throw new BridgeError('send/network', `无法连接企业微信接口：${describe(error)}`, error)
    }
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    const errcode = body !== null && typeof body === 'object' && typeof body.errcode === 'number' ? body.errcode : -1
    const errmsg = body !== null && typeof body === 'object' && typeof body.errmsg === 'string' ? body.errmsg : `HTTP ${response.status}`
    const ok = response.ok && errcode === 0
    lastSend = { ok, mode: 'sent', errcode, errmsg, time: started }
    if (!ok) {
      counters.sendFailed += 1
      throw new BridgeError('send/wecom', `企业微信拒绝了这条消息（errcode ${errcode}: ${errmsg}）`)
    }
    counters.sent += 1
    record('sent', { mode: 'sent', errcode, bytes: JSON.stringify(payload).length })
    return { ok: true, mode: 'sent', errcode, errmsg }
  }

  /**
   * Build one robot message payload from user-facing arguments.
   * @param input text or markdown plus mention options.
   * @param defaults apply the configured default mentions (tool sends only).
   */
  const buildMessage = (input, defaults = true) => {
    const markdown = typeof input.markdown === 'string' ? input.markdown : ''
    const text = typeof input.text === 'string' ? input.text : ''
    if (markdown.trim() === '' && text.trim() === '') {
      throw new BridgeError('send/empty', '消息内容为空，text 和 markdown 至少提供一个')
    }
    if (markdown.trim() !== '') {
      const bounded = clampBytes(markdown.trim(), MAX_MARKDOWN_BYTES)
      return { payload: { msgtype: 'markdown', markdown: { content: bounded.text } }, truncated: bounded.truncated }
    }
    const configuredMobiles = defaults === true && Array.isArray(settings.webhook.defaultAtMobiles)
      ? settings.webhook.defaultAtMobiles
      : []
    const requested = Array.isArray(input.atMobiles) ? input.atMobiles : configuredMobiles
    const mentions = []
    for (const mobile of requested) {
      if (typeof mobile === 'string' && mobile.trim() !== '') mentions.push(mobile.trim())
    }
    const atAll = input.atAll === true || (input.atAll === undefined && defaults === true && settings.webhook.defaultAtAll === true)
    const bounded = clampBytes(text.trim(), MAX_TEXT_BYTES)
    const textBody = { content: bounded.text }
    if (mentions.length > 0) textBody.mentioned_mobile_list = mentions
    if (atAll) textBody.mentioned_list = ['@all']
    return { payload: { msgtype: 'text', text: textBody }, truncated: bounded.truncated }
  }

  // ---- inbound crypto ---------------------------------------------------

  /**
   * Read one message and return its reply text.
   * @param input message input.
   * @param options `defaults: false` skips the configured default mentions.
   */
  const sendMessage = async (input, options = {}) => {
    const built = buildMessage(input, options.defaults !== false)
    const result = await sendPayload(built.payload)
    return { ...result, truncated: built.truncated }
  }

  /**
   * Post one plain-text reply to a WeCom smart-robot `response_url`.
   * The URL is a one-time capability valid for one hour; it needs no signature.
   * @param url response_url from the callback.
   * @param content text to answer.
   */
  const sendResponseUrl = async (url, content) => {
    let parsed
    try {
      parsed = new URL(url)
    } catch (error) {
      throw new BridgeError('response-url/invalid', 'response_url 不是合法 URL', error)
    }
    const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1'
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
      throw new BridgeError('response-url/invalid', 'response_url 必须是 https 地址')
    }
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msgtype: 'text', text: { content } }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
    } catch (error) {
      throw new BridgeError('response-url/network', `无法连接 response_url：${describe(error)}`, error)
    }
    if (!response.ok) throw new BridgeError('response-url/http', `response_url 返回 HTTP ${response.status}`)
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (body !== null && typeof body === 'object' && typeof body.errcode === 'number' && body.errcode !== 0) {
      throw new BridgeError('response-url/errcode', `response_url 返回 errcode ${body.errcode}`)
    }
    record('sent', { mode: 'response_url', bytes: Buffer.byteLength(content, 'utf8') })
  }

  // ---- inbound listener -------------------------------------------------

  /**
   * Start the callback listener with the current settings.
   */
  const startListener = () => {
    if (listener !== null) return
    const inbound = settings.inbound
    if (inbound.enabled !== true || inbound.mode !== 'callback') return
    const base = normalizePath(inbound.path)
    const server = createServer((request, response) => {
      handleCallbackRequest(request, response, base).catch((error) => {
        recordError('callback', error)
        try {
          if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('error')
        } catch {
          // The socket may already be gone.
        }
      })
    })
    server.on('error', (error) => {
      listenerState.running = false
      listenerState.error = describeListenError(error, settings.inbound.host, settings.inbound.port)
      recordError('listener', error)
    })
    server.listen(inbound.port, inbound.host, () => {
      listenerState.running = true
      listenerState.host = inbound.host
      listenerState.port = inbound.port
      listenerState.path = base
      listenerState.startedAt = Date.now()
      listenerState.error = null
      listenerState.warning = inbound.host !== '127.0.0.1' && inbound.host !== 'localhost'
        ? '监听在非回环地址，请确认 Token/EncodingAESKey 已配置且网络可信'
        : null
      record('listener', { state: 'started', host: inbound.host, port: inbound.port, path: base })
    })
    listener = server
  }

  /**
   * Stop the callback listener and wait for its sockets to close.
   */
  const stopListener = async () => {
    const server = listener
    listener = null
    listenerState.running = false
    if (server === null) return
    await new Promise((resolvePromise) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolvePromise(undefined)
      }
      server.close(done)
      try {
        server.closeAllConnections?.()
      } catch {
        // Node 18 without closeAllConnections; the timeout still covers it.
      }
      setTimeout(done, 3000)
    })
    record('listener', { state: 'stopped' })
  }

  /**
   * Start the smart-robot long connection when the bridge uses that mode.
   */
  const startLonglink = () => {
    if (longlink !== null) return
    const inbound = settings.inbound
    if (inbound.enabled !== true || inbound.mode !== 'longlink') return
    const config = inbound.longlink
    longlinkState.wsUrl = config.wsUrl
    longlinkState.botId = maskId(config.botId)
    longlink = createLonglinkClient({
      wsUrl: config.wsUrl,
      botId: config.botId,
      secret: config.secret,
      log: (text) => record('longlink', { message: text }),
      onState: (state) => {
        Object.assign(longlinkState, state)
        longlinkState.botId = maskId(config.botId)
        longlinkState.wsUrl = config.wsUrl
        if (state.state === 'connected') record('longlink', { state: 'connected' })
        else if (state.state === 'kicked') record('longlink', { state: 'kicked', message: state.lastError ?? '' })
        else if (state.state === 'reconnecting') record('longlink', { state: 'reconnecting', attempts: state.attempts, message: state.lastError ?? '' })
        else if (state.state === 'error') record('longlink', { state: 'error', message: state.lastError ?? '' })
      },
      onMessage: ({ body, reqId }) => {
        const message = normalizeWecomMessage(JSON.stringify(body))
        message.longlink = { reqId }
        const chatType = typeof body.chattype === 'string' ? body.chattype : ''
        const chatId = chatType === 'group' ? String(body.chatid ?? '') : String(body.from?.userid ?? '')
        if (chatId !== '') lastChat = { kind: 'longlink', chatId, chatType: chatType === 'group' ? 2 : 1, at: Date.now() }
        acceptInbound(message, 'longlink')
      },
      onEvent: ({ body, eventType }) => {
        record('longlink-event', { eventtype: String(eventType ?? ''), userid: String(body.from?.userid ?? '') })
      },
    })
    longlink.start()
    record('longlink', { state: 'starting', wsUrl: config.wsUrl })
  }

  /**
   * Stop the long connection and clear its status.
   */
  const stopLonglink = () => {
    const client = longlink
    longlink = null
    if (client !== null) {
      try {
        client.stop()
      } catch {
        // A dead client needs no further cleanup.
      }
    }
    Object.assign(longlinkState, {
      state: 'idle',
      connectedAt: null,
      attempts: 0,
      kicked: false,
      lastError: null,
      lastEventAt: null,
      receivedFrames: 0,
      sentFrames: 0,
      wsUrl: '',
      botId: '',
    })
  }

  /**
   * Persist the BotID/Secret obtained through the WeCom scan flow.
   * @param botId smart-robot bot id.
   * @param secret long-connection secret.
   */
  const saveLonglinkCredentials = (botId, secret) => {
    settings = {
      ...settings,
      inbound: {
        ...settings.inbound,
        longlink: { ...settings.inbound.longlink, botId, secret },
      },
    }
    saveConfig(settings)
    // Reconnect with the fresh credentials if the transport is already on.
    if (settings.inbound.enabled === true && settings.inbound.mode === 'longlink') {
      stopLonglink()
      startLonglink()
    }
    record('longlink', { state: 'credentials', botId: maskId(botId) })
  }

  /**
   * Start the personal-WeChat iLink channel (independent of the enterprise mode).
   */
  const startWeixin = () => {
    if (weixin !== null) return
    const config = settings.inbound.weixin
    if (config.enabled !== true || config.botToken.trim() === '') return
    const client = createIlinkClient({
      token: config.botToken,
      baseUrl: config.baseUrl,
      log: (text) => record('weixin', { message: text }),
      onState: (state) => {
        Object.assign(weixinState, state)
        weixinState.baseUrl = config.baseUrl
        if (state.state === 'connected') record('weixin', { state: 'connected' })
        else if (state.state === 'error') record('weixin', { state: 'error', message: state.lastError ?? '' })
        else if (state.state === 'reconnecting') record('weixin', { state: 'reconnecting', attempts: state.attempts, message: state.lastError ?? '' })
      },
      onMessage: (message) => {
        message.ilink = { toUserId: message.from, contextToken: message.contextToken }
        lastChat = { kind: 'weixin', toUserId: message.from, contextToken: message.contextToken, at: Date.now() }
        acceptInbound(message, 'weixin')
      },
    })
    weixin = client
    client.start()
    record('weixin', { state: 'starting', baseUrl: config.baseUrl })
  }

  /**
   * Stop the personal-WeChat channel and clear its status.
   */
  const stopWeixin = () => {
    const client = weixin
    weixin = null
    if (client !== null) {
      try {
        client.stop()
      } catch {
        // A dead client needs no further cleanup.
      }
    }
    Object.assign(weixinState, {
      state: 'idle',
      connectedAt: null,
      lastEventAt: null,
      lastError: null,
      received: 0,
      sent: 0,
      attempts: 0,
      baseUrl: '',
    })
  }

  /**
   * Persist the personal-WeChat bot token obtained from the login QR.
   * @param botToken iLink bot token (`<botid>@im.bot:<secret>`).
   * @param baseUrl API origin returned by the login flow.
   */
  const saveWeixinCredentials = (botToken, baseUrl) => {
    settings = {
      ...settings,
      inbound: {
        ...settings.inbound,
        weixin: {
          ...settings.inbound.weixin,
          enabled: true,
          botToken,
          baseUrl: normalizeIlinkBaseUrl(baseUrl),
        },
      },
    }
    saveConfig(settings)
    stopWeixin()
    startWeixin()
    record('weixin', { state: 'credentials', botId: maskId(String(botToken).split(':')[0] ?? '') })
  }

  /** Abort a running personal-WeChat login poll loop. */
  const stopWeixinLogin = () => {
    if (weixinLoginController !== null) {
      try {
        weixinLoginController.abort()
      } catch {
        // ignore
      }
      weixinLoginController = null
    }
  }

  /**
   * Start a personal-WeChat QR login: fetch a QR, then long-poll the status in
   * the background and save the token once the phone confirms.
   * @returns current login state snapshot.
   */
  const startWeixinLogin = async () => {
    if (weixinLogin !== null && weixinLogin.status === 'waiting') return weixinLogin
    stopWeixinLogin()
    const session = await requestLoginQr({ baseUrl: settings.inbound.weixin.baseUrl })
    weixinLogin = {
      qrcode: session.qrcode,
      qrUrl: session.qrUrl,
      status: 'waiting',
      startedAt: Date.now(),
      error: null,
    }
    record('weixin', { state: 'login-started' })
    const controller = new AbortController()
    weixinLoginController = controller
    const deadline = Date.now() + 5 * 60 * 1000
    void (async () => {
      try {
        while (!controller.signal.aborted && Date.now() < deadline) {
          if (weixinLogin === null || weixinLogin.qrcode !== session.qrcode) return
          let result
          try {
            result = await pollLoginStatus(session.qrcode, { baseUrl: session.baseUrl, signal: controller.signal })
          } catch (error) {
            if (controller.signal.aborted) return
            weixinLogin = { ...weixinLogin, status: 'failed', error: describe(error) }
            record('weixin', { state: 'login-failed', message: describe(error) })
            return
          }
          if (result.status === 'confirmed') {
            weixinLogin = { ...weixinLogin, status: 'confirmed' }
            saveWeixinCredentials(result.botToken, result.baseUrl)
            record('weixin', { state: 'login-confirmed' })
            return
          }
          if (result.status === 'expired') {
            weixinLogin = { ...weixinLogin, status: 'expired', error: '二维码已过期，请重新生成' }
            record('weixin', { state: 'login-expired' })
            return
          }
          if (result.status === 'failed') {
            weixinLogin = { ...weixinLogin, status: 'failed', error: result.message ?? '登录失败' }
            record('weixin', { state: 'login-failed', message: result.message ?? '' })
            return
          }
        }
        if (!controller.signal.aborted && weixinLogin !== null && weixinLogin.status === 'waiting') {
          weixinLogin = { ...weixinLogin, status: 'expired', error: '登录超时，请重新扫码' }
        }
      } finally {
        if (weixinLoginController === controller) weixinLoginController = null
      }
    })()
    return weixinLogin
  }

  /**
   * Log the personal WeChat bot out and stop its channel.
   */
  const logoutWeixin = () => {
    stopWeixinLogin()
    weixinLogin = null
    stopWeixin()
    settings = {
      ...settings,
      inbound: {
        ...settings.inbound,
        weixin: { ...settings.inbound.weixin, botToken: '' },
      },
    }
    saveConfig(settings)
    record('weixin', { state: 'logged-out' })
  }

  /**
   * Start whichever inbound transport the current mode selected.
   */
  const startInbound = () => {
    // The personal-WeChat channel is independent of the enterprise mode.
    startWeixin()
    if (settings.inbound.enabled !== true) return
    if (settings.inbound.mode === 'longlink') startLonglink()
    else startListener()
  }

  /**
   * Apply a settings change and restart the inbound transport when it changed.
   * @param next complete next settings object.
   */
  const replaceSettings = async (next) => {
    const inboundChanged = JSON.stringify(next.inbound) !== JSON.stringify(settings.inbound)
    settings = next
    saveConfig(settings)
    if (inboundChanged) {
      await stopListener()
      stopLonglink()
      stopWeixin()
      startInbound()
    }
  }

  /**
   * Wait briefly for the inbound transport to settle so a save response already
   * reports its final state instead of "not connected".
   * @param timeoutMs how long to wait.
   */
  const waitForListener = async (timeoutMs) => {
    if (weixin !== null) {
      const weixinDeadline = Date.now() + timeoutMs
      while (Date.now() < weixinDeadline) {
        if (weixinState.state === 'connected' || weixinState.state === 'error') break
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
      }
    }
    if (settings.inbound.enabled !== true) return
    if (settings.inbound.mode === 'longlink') {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (longlinkState.state === 'connected' || longlinkState.state === 'kicked' || longlinkState.state === 'error') return
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
      }
      return
    }
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (listenerState.running || listenerState.error !== null) return
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 25))
    }
  }

  /**
   * Route one callback-listener request.
   * @param request incoming request.
   * @param response outgoing response.
   * @param base configured WeCom callback path.
   */
  const handleCallbackRequest = async (request, response, base) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    if (request.method === 'GET' && path === '/health') {
      sendJson(response, 200, {
        ok: true,
        plugin: PLUGIN_NAME,
        listener: { running: listenerState.running, host: listenerState.host, port: listenerState.port, path: base },
        counters,
        inbox: inbox.length,
      })
      return
    }
    if (request.method === 'GET' && path === base) {
      await handleUrlVerification(request, response, url)
      return
    }
    if (request.method === 'POST' && path === base) {
      await handleWecomCallback(request, response, url)
      return
    }
    if (request.method === 'POST' && path === '/hook') {
      await handlePlainHook(request, response, url)
      return
    }
    sendJson(response, 404, { ok: false, code: 'not-found' })
  }

  /**
   * WeCom URL verification: verify the signature, decrypt echostr, echo it.
   * @param request incoming GET.
   * @param response outgoing response.
   * @param url parsed request URL.
   */
  const handleUrlVerification = async (request, response, url) => {
    const token = settings.inbound.token.trim()
    const encodingAESKey = settings.inbound.encodingAESKey.trim()
    const echostr = url.searchParams.get('echostr') ?? ''
    const timestamp = url.searchParams.get('timestamp') ?? ''
    const nonce = url.searchParams.get('nonce') ?? ''
    const msgSignature = url.searchParams.get('msg_signature') ?? ''
    if (token === '' || encodingAESKey === '') {
      counters.rejected += 1
      respondText(response, 500, 'token/encodingAESKey 未配置')
      return
    }
    const expected = signatureOf(token, timestamp, nonce, echostr)
    if (msgSignature.toLowerCase() !== expected) {
      counters.rejected += 1
      record('rejected', { reason: 'signature', path: '/wecom' })
      respondText(response, 403, 'invalid signature')
      return
    }
    let decrypted
    try {
      decrypted = decryptWecom(encodingAESKey, echostr)
    } catch (error) {
      counters.rejected += 1
      throw new BridgeError('callback/decrypt', `echostr 解密失败：${describe(error)}`, error)
    }
    const receiveId = settings.inbound.receiveId.trim()
    if (receiveId !== '' && decrypted.receiveId !== '' && decrypted.receiveId !== receiveId) {
      counters.rejected += 1
      respondText(response, 403, `receiveId 不匹配：${decrypted.receiveId}`)
      return
    }
    record('verified', { receiveId: decrypted.receiveId })
    respondText(response, 200, decrypted.message)
  }

  /**
   * WeCom message callback: verify, decrypt, normalize, buffer, acknowledge.
   * @param request incoming POST.
   * @param response outgoing response.
   */
  const handleWecomCallback = async (request, response) => {
    const raw = await readBody(request, MAX_BODY_BYTES)
    const token = settings.inbound.token.trim()
    const encodingAESKey = settings.inbound.encodingAESKey.trim()
    if (token === '' || encodingAESKey === '') {
      counters.rejected += 1
      respondText(response, 500, 'token/encodingAESKey 未配置')
      return
    }
    const body = raw.toString('utf8')
    const encrypt = extractEncrypt(body)
    if (encrypt === '') {
      counters.rejected += 1
      respondText(response, 400, 'missing encrypt payload')
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const timestamp = url.searchParams.get('timestamp') ?? ''
    const nonce = url.searchParams.get('nonce') ?? ''
    const msgSignature = url.searchParams.get('msg_signature') ?? ''
    const expected = signatureOf(token, timestamp, nonce, encrypt)
    if (msgSignature.toLowerCase() !== expected) {
      counters.rejected += 1
      record('rejected', { reason: 'signature', path: '/wecom' })
      respondText(response, 403, 'invalid signature')
      return
    }
    let decrypted
    try {
      decrypted = decryptWecom(encodingAESKey, encrypt)
    } catch (error) {
      counters.rejected += 1
      throw new BridgeError('callback/decrypt', `回调报文解密失败：${describe(error)}`, error)
    }
    const receiveId = settings.inbound.receiveId.trim()
    if (receiveId !== '' && decrypted.receiveId !== '' && decrypted.receiveId !== receiveId) {
      counters.rejected += 1
      respondText(response, 403, `receiveId 不匹配：${decrypted.receiveId}`)
      return
    }
    // WeCom requires an answer within 5 seconds (it retries 3 times). Reply
    // immediately: with an encrypted passive acknowledgment when enabled, and
    // with an empty 200 otherwise. The real answer is pushed asynchronously
    // through `response_url` or the group-robot webhook.
    const message = normalizeWecomMessage(decrypted.message)
    const ackText = settings.inbound.autoForward === true
      ? '已收到，DSH 正在处理…'
      : '已收到。当前未开启自动转发，可在 DSH 里用 wechat_inbox 查看。'
    if (settings.inbound.ackOnReceive === true) {
      if (body.trim().startsWith('{')) {
        respondJson(response, 200, buildEncryptedReply(
          encodingAESKey,
          token,
          { msgtype: 'text', text: { content: ackText } },
          nonce,
          receiveId,
        ))
      } else {
        respondText(response, 200, buildXmlReply(
          encodingAESKey,
          token,
          `<xml><Content><![CDATA[${ackText}]]></Content></xml>`,
          nonce,
          receiveId,
        ), { 'content-type': 'application/xml; charset=utf-8' })
      }
    } else {
      respondText(response, 200, '')
    }
    acceptInbound(message, 'wecom')
  }

  /**
   * Plain JSON ingress for local testing or another forwarder.
   * @param request incoming POST.
   * @param response outgoing response.
   * @param url parsed request URL.
   */
  const handlePlainHook = async (request, response, url) => {
    const secret = settings.inbound.plainHookSecret.trim()
    if (secret === '') {
      counters.rejected += 1
      sendJson(response, 503, { ok: false, code: 'hook/disabled', message: '未设置明文 hook 密钥，/hook 已关闭' })
      return
    }
    const presented = request.headers['x-wechat-secret'] ?? url.searchParams.get('secret') ?? ''
    if (typeof presented !== 'string' || presented !== secret) {
      counters.rejected += 1
      record('rejected', { reason: 'secret', path: '/hook' })
      sendJson(response, 403, { ok: false, code: 'hook/unauthorized', message: 'hook 密钥不正确' })
      return
    }
    let payload
    try {
      payload = JSON.parse((await readBody(request, MAX_BODY_BYTES)).toString('utf8'))
    } catch (error) {
      sendJson(response, 400, { ok: false, code: 'hook/bad-json', message: describe(error) })
      return
    }
    if (payload === null || typeof payload !== 'object' || typeof payload.text !== 'string' || payload.text.trim() === '') {
      sendJson(response, 400, { ok: false, code: 'hook/bad-body', message: '需要 JSON 对象且 text 为字符串' })
      return
    }
    const message = {
      from: typeof payload.sender === 'string' && payload.sender !== '' ? payload.sender : '本地测试',
      to: '',
      chatId: typeof payload.chatId === 'string' ? payload.chatId : '',
      msgType: typeof payload.msgType === 'string' ? payload.msgType : 'text',
      content: payload.text,
      msgId: typeof payload.msgId === 'string' ? payload.msgId : randomUUID(),
      agentId: '',
      receivedAt: Date.now(),
      source: 'hook',
    }
    acceptInbound(message, 'hook')
    sendJson(response, 200, { ok: true, received: message.msgId, forwarded: settings.inbound.autoForward === true })
  }

  // ---- inbound pipeline -------------------------------------------------

  /** Recently seen message ids, used to drop WeCom's retry duplicates. */
  const seenMessageIds = new Set()

  /**
   * Buffer one normalized message and optionally forward it into a Session.
   * @param message normalized inbound message.
   * @param source ingress name.
   */
  const acceptInbound = (message, source) => {
    if (message.msgId !== '' && seenMessageIds.has(message.msgId)) {
      counters.duplicates += 1
      record('duplicate', { msgId: message.msgId })
      return
    }
    if (message.msgId !== '') {
      seenMessageIds.add(message.msgId)
      if (seenMessageIds.size > 500) {
        const oldest = seenMessageIds.values().next().value
        seenMessageIds.delete(oldest)
      }
    }
    counters.received += 1
    const entry = { ...message, source, receivedAt: message.receivedAt ?? Date.now() }
    inbox.push(entry)
    if (inbox.length > MAX_INBOX) inbox.splice(0, inbox.length - MAX_INBOX)
    persistInbox(inbox)
    record('received', { from: entry.from, chatId: entry.chatId, msgType: entry.msgType, source })
    if (settings.inbound.autoForward === true) {
      forwardQueue = forwardQueue.then(() => forwardMessage(entry)).catch((error) => {
        recordError('forward', error)
        return pushFailureNotice(entry, error)
      })
    } else if (entry.longlink !== undefined && longlink !== null && longlink.isConnected()) {
      // The robot should always answer the human; without forwarding it only
      // says where the message went.
      const text = '已收到。当前未开启自动转发，可在 DSH 里用 wechat_inbox 查看。'
      if (longlink.reply(entry.longlink.reqId, { msgtype: 'markdown', markdown: { content: text } }) === true) {
        record('sent', { mode: 'longlink', bytes: Buffer.byteLength(text, 'utf8') })
      }
    } else if (entry.ilink !== undefined && weixin !== null && weixin.isConnected()) {
      const text = '已收到。当前未开启自动转发，可在 DSH 里用 wechat_inbox 查看。'
      void weixin.sendText(entry.ilink.toUserId, entry.ilink.contextToken, text)
        .then(() => { record('sent', { mode: 'weixin', bytes: Buffer.byteLength(text, 'utf8') }) })
        .catch((error) => { recordError('weixin send', error) })
    }
  }

  /**
   * Forward one received message into a DSH Session and push the answer back.
   * @param message normalized inbound message.
   */
  const forwardMessage = async (message) => {
    const controller = ctx.get('sessionController')
    if (controller === undefined) {
      throw new BridgeError('forward/unavailable', '当前 profile 没有 sessionController，无法把微信消息转发给 DSH')
    }
    // Long-connection chats get an immediate stream placeholder; the same
    // stream is finished with the answer later.
    if (message.longlink !== undefined && longlink !== null && longlink.isConnected()) {
      const streamId = 'stream-' + randomUUID()
      message.longlink.streamId = streamId
      longlink.reply(message.longlink.reqId, {
        msgtype: 'stream',
        stream: { id: streamId, finish: false, content: '已收到，DSH 正在处理…' },
      })
    }
    // Personal WeChat has no stream placeholder: send a plain acknowledgment.
    if (message.ilink !== undefined && weixin !== null && weixin.isConnected() && settings.inbound.ackOnReceive === true) {
      void weixin.sendText(message.ilink.toUserId, message.ilink.contextToken, '已收到，DSH 正在处理…').catch(() => undefined)
    }
    if (settings.inbound.ackOnReceive === true) {
      await sendMessage({ text: `已收到微信消息，正在处理：${message.content.slice(0, 60)}` }, { defaults: false }).catch(() => undefined)
    }
    let sessionId = await resolveSession(controller, message)
    const promptText = renderPrompt(message)
    // Remote-shaped controller methods take a caller AbortSignal; direct Host
    // calls still have to supply one.
    const signal = new AbortController().signal
    let cursor
    try {
      const before = await controller.state({ sessionId }, signal)
      if (before !== null && typeof before === 'object' && typeof before.cursor === 'number') cursor = before.cursor
    } catch {
      cursor = undefined
    }
    try {
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
        clientTimeZone: timeZone(),
      }, signal)
    } catch (error) {
      const messageText = describe(error)
      throw new BridgeError('forward/prompt', `无法把消息送进 DSH 会话：${messageText}`, error)
    }
    const waited = await controller.wait({
      sessionId,
      timeoutMs: TURN_TIMEOUT_MS,
      maxMessages: 40,
      ...(cursor === undefined ? {} : { afterSeq: cursor }),
    }, signal)
    let reply = extractReply(waited !== null && typeof waited === 'object' && waited.output !== undefined ? waited.output.records : [])
    if (reply === '') {
      try {
        const page = await controller.events({ address: { kind: 'session', sessionId }, maxMessages: 40 }, signal)
        reply = extractReply(page !== null && typeof page === 'object' ? page.records : [])
      } catch {
        reply = ''
      }
    }
    if (reply === '') {
      reply = waited !== null && typeof waited === 'object' && waited.reason === 'timeout'
        ? '（DSH 仍在处理这条消息，稍后可以在 DSH 会话里查看结果）'
        : '（DSH 会话结束后没有产生文本回复）'
    }
    counters.forwarded += 1
    record('forwarded', { sessionId, chars: reply.length })
    await pushReply(message, reply)
  }

  /**
   * Reuse or create the DSH Session that answers one WeChat chat.
   * @param controller Host session controller.
   * @param message normalized inbound message.
   * @returns the Session id to prompt.
   */
  const resolveSession = async (controller, message) => {
    const chatKey = message.chatId !== '' ? message.chatId : (message.from !== '' ? message.from : 'default')
    const reuseMinutes = Number(settings.inbound.reuseSessionMinutes)
    const reuseMs = (Number.isFinite(reuseMinutes) && reuseMinutes > 0 ? reuseMinutes : 120) * 60 * 1000
    const known = sessions.get(chatKey)
    if (known !== undefined && Date.now() - known.at < reuseMs) {
      try {
        await controller.state({ sessionId: known.sessionId }, new AbortController().signal)
        return known.sessionId
      } catch {
        sessions.delete(chatKey)
      }
    }
    const workspacePath = settings.inbound.workspacePath.trim()
    const created = await controller.create(workspacePath === '' ? {} : { cwd: workspacePath })
    if (created === null || typeof created !== 'object' || typeof created.sessionId !== 'string') {
      throw new BridgeError('forward/create', 'sessionController.create 没有返回会话 id')
    }
    sessions.set(chatKey, { sessionId: created.sessionId, at: Date.now() })
    record('session', { chatKey, sessionId: created.sessionId })
    // Keep the map from growing without bound.
    for (const [key, value] of sessions) {
      if (Date.now() - value.at > 24 * 60 * 60 * 1000) sessions.delete(key)
    }
    return created.sessionId
  }

  /**
   * Push one assistant answer back to the WeChat conversation.
   *
   * A callback may carry a one-time `response_url`; when enabled it is used for
   * the first chunk (plain JSON, no signature) and the group-robot webhook
   * carries the rest or serves as the fallback.
   * @param message inbound message being answered.
   * @param reply assistant text.
   */
  const pushReply = async (message, reply) => {
    if (message.longlink !== undefined && longlink !== null && longlink.isConnected()) {
      const bounded = clampBytes(`【DSH 回复】\n${reply}`, MAX_LONG_REPLY_BYTES)
      const streamId = message.longlink.streamId
      let sent = false
      if (streamId !== undefined) {
        sent = longlink.reply(message.longlink.reqId, {
          msgtype: 'stream',
          stream: { id: streamId, finish: true, content: bounded.text },
        })
      }
      if (sent !== true) {
        sent = longlink.reply(message.longlink.reqId, { msgtype: 'markdown', markdown: { content: bounded.text } })
      }
      if (sent !== true) throw new BridgeError('reply/longlink', '长连接未就绪，回答没有发出去')
      counters.replies += 1
      record('replied', { via: 'longlink', chars: bounded.text.length, truncated: bounded.truncated })
      return
    }
    if (message.ilink !== undefined && weixin !== null && weixin.isConnected()) {
      const chunks = splitText(reply, MAX_TEXT_BYTES, MAX_REPLY_CHUNKS)
      let delivered = 0
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = index === 0 ? chunks[index] : `（续 ${index + 1}/${chunks.length}）\n${chunks[index]}`
        await weixin.sendText(message.ilink.toUserId, message.ilink.contextToken, chunk)
        delivered += 1
      }
      counters.replies += 1
      record('replied', { via: 'weixin', chars: reply.length, chunks: delivered, truncated: chunks.length >= MAX_REPLY_CHUNKS })
      return
    }
    const chunks = splitText(`【DSH 回复】\n${reply}`, MAX_TEXT_BYTES, MAX_REPLY_CHUNKS)
    let delivered = 0
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = index === 0 ? chunks[index] : `（续 ${index + 1}/${chunks.length}）\n${chunks[index]}`
      if (index === 0 && settings.inbound.replyViaResponseUrl === true && typeof message.responseUrl === 'string' && message.responseUrl !== '') {
        try {
          await sendResponseUrl(message.responseUrl, chunk)
          counters.responseUrlReplies += 1
          delivered += 1
          continue
        } catch (error) {
          recordError('response_url', error)
        }
      }
      await sendMessage({ text: chunk }, { defaults: false })
      delivered += 1
    }
    counters.replies += 1
    record('replied', { to: message.from, chunks: delivered, truncated: chunks.length >= MAX_REPLY_CHUNKS })
  }

  /**
   * Tell the group that one forwarded message could not be processed.
   * @param message inbound message.
   * @param error failure.
   */
  const pushFailureNotice = async (message, error) => {
    const text = `【DSH 微信桥接】处理失败：${describe(error)}`
    if (message.longlink !== undefined && longlink !== null && longlink.isConnected()) {
      const streamId = message.longlink.streamId
      const content = clampBytes(text, MAX_LONG_REPLY_BYTES).text
      const sent = streamId !== undefined && longlink.reply(message.longlink.reqId, {
        msgtype: 'stream',
        stream: { id: streamId, finish: true, content },
      })
      if (sent !== true) longlink.reply(message.longlink.reqId, { msgtype: 'markdown', markdown: { content } })
      return
    }
    if (message.ilink !== undefined && weixin !== null && weixin.isConnected()) {
      await weixin.sendText(message.ilink.toUserId, message.ilink.contextToken, clampBytes(text, MAX_TEXT_BYTES).text).catch(() => undefined)
      return
    }
    await sendMessage({ text: clampBytes(text, MAX_TEXT_BYTES).text }, { defaults: false }).catch(() => undefined)
  }

  // ---- Host routes for the settings page --------------------------------

  /**
   * Register one authenticated page route.
   * @param path route suffix after `/dsh-wechat`.
   * @param handler page handler.
   */
  const registerRoute = (path, handler) => {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: ROUTE_BASE + path,
      handler: (request, response) => {
        // The Web server's required-auth fence (default since DSH 0.2.2-rc.2)
        // already rejects unauthenticated requests before this handler runs.
        handler(request, response).catch((error) => {
          recordError('route ' + path, error)
          sendJson(response, 500, {
            ok: false,
            code: error instanceof BridgeError ? error.code : 'internal',
            message: describe(error),
          })
        })
      },
    }), 'wechat-bridge: route ' + path)
  }

  registerRoute('/state', async (request, response) => {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
      return
    }
    sendJson(response, 200, statePayload())
  })

  registerRoute('/config', async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
      return
    }
    let payload
    try {
      payload = JSON.parse((await readBody(request, MAX_BODY_BYTES)).toString('utf8'))
    } catch (error) {
      sendJson(response, 400, { ok: false, code: 'config/bad-json', message: describe(error) })
      return
    }
    if (payload === null || typeof payload !== 'object' || payload.config === null || typeof payload.config !== 'object') {
      sendJson(response, 400, { ok: false, code: 'config/bad-body', message: '请求需要 { config } 对象' })
      return
    }
    let next
    try {
      next = sanitizeConfig(mergeConfig(DEFAULT_CONFIG, payload.config))
    } catch (error) {
      sendJson(response, 400, { ok: false, code: error instanceof BridgeError ? error.code : 'config/invalid', message: describe(error) })
      return
    }
    await replaceSettings(next)
    await waitForListener(1500)
    sendJson(response, 200, statePayload())
  })

  registerRoute('/test', async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
      return
    }
    let body = {}
    try {
      body = JSON.parse((await readBody(request, MAX_BODY_BYTES)).toString('utf8') || '{}')
    } catch {
      body = {}
    }
    const text = body !== null && typeof body === 'object' && typeof body.text === 'string' && body.text.trim() !== ''
      ? body.text.trim()
      : `[DSH 微信桥接] 测试消息 ${new Date().toLocaleString('zh-CN', { hour12: false })}`
    try {
      const result = await sendMessage({ text }, { defaults: false })
      sendJson(response, 200, { ok: true, result })
    } catch (error) {
      sendJson(response, 502, { ok: false, code: error instanceof BridgeError ? error.code : 'send/failed', message: describe(error) })
    }
  })

  registerRoute('/inbox', async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const limit = Math.max(1, Math.min(MAX_INBOX, Number(url.searchParams.get('limit') ?? '50') || 50))
    sendJson(response, 200, { ok: true, messages: inbox.slice(-limit).reverse() })
  })

  /**
   * "Scan to create smart robot": WeCom's public quick-create flow.
   * POST starts one session and returns the QR page; GET polls it and stores
   * the BotID/Secret once the phone confirms.
   */
  registerRoute('/longlink/qr', async (request, response) => {
    if (request.method === 'POST') {
      let session
      try {
        session = await requestQrCode({ signal: AbortSignal.timeout(15000) })
      } catch (error) {
        recordError('qr', error)
        sendJson(response, 502, {
          ok: false,
          code: error instanceof Error && typeof error.code === 'string' ? error.code : 'qr/failed',
          message: describe(error),
        })
        return
      }
      pendingQr = {
        scode: session.scode,
        pageUrl: session.pageUrl,
        authUrl: session.authUrl,
        startedAt: Date.now(),
      }
      record('qr', { state: 'started' })
      sendJson(response, 200, {
        ok: true,
        status: 'waiting',
        pageUrl: session.pageUrl,
        authUrl: session.authUrl,
        expiresInSec: Math.floor(QR_SESSION_TIMEOUT_MS / 1000),
      })
      return
    }
    if (request.method === 'GET') {
      if (pendingQr === null || Date.now() - pendingQr.startedAt > QR_SESSION_TIMEOUT_MS) {
        pendingQr = null
        sendJson(response, 200, { ok: true, status: 'expired' })
        return
      }
      let result
      try {
        result = await queryQrResult(pendingQr.scode, { signal: AbortSignal.timeout(15000) })
      } catch (error) {
        recordError('qr', error)
        sendJson(response, 502, {
          ok: false,
          code: error instanceof Error && typeof error.code === 'string' ? error.code : 'qr/failed',
          message: describe(error),
        })
        return
      }
      if (result.status === 'pending') {
        sendJson(response, 200, { ok: true, status: 'pending' })
        return
      }
      if (result.status === 'success') {
        try {
          saveLonglinkCredentials(result.botId, result.secret)
        } catch (error) {
          pendingQr = null
          recordError('qr', error)
          sendJson(response, 500, { ok: false, code: 'qr/save-failed', message: '扫码成功但保存凭据失败：' + describe(error) })
          return
        }
        pendingQr = null
        record('qr', { state: 'success', botId: maskId(result.botId) })
        sendJson(response, 200, { ok: true, status: 'success', botId: maskId(result.botId) })
        return
      }
      pendingQr = null
      record('qr', { state: 'failed', message: result.message ?? '' })
      sendJson(response, 200, { ok: true, status: 'failed', message: result.message ?? '扫码未完成' })
      return
    }
    sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
  })

  /**
   * Personal-WeChat QR login: POST starts a session, GET reports it, and
   * POST /weixin/logout clears the saved token.
   */
  registerRoute('/weixin/login', async (request, response) => {
    if (request.method === 'POST') {
      try {
        const state = await startWeixinLogin()
        sendJson(response, 200, {
          ok: true,
          status: state.status,
          qrUrl: state.qrUrl,
          error: state.error ?? null,
        })
      } catch (error) {
        recordError('weixin qr', error)
        sendJson(response, 502, { ok: false, code: 'weixin/qr', message: describe(error) })
      }
      return
    }
    if (request.method === 'GET') {
      sendJson(response, 200, {
        ok: true,
        login: weixinLogin === null
          ? { status: settings.inbound.weixin.botToken === '' ? 'idle' : 'logged-in', error: null }
          : {
            status: weixinLogin.status,
            qrUrl: weixinLogin.qrUrl,
            startedAt: weixinLogin.startedAt,
            error: weixinLogin.error ?? null,
          },
        tokenSet: settings.inbound.weixin.botToken !== '',
        enabled: settings.inbound.weixin.enabled === true,
      })
      return
    }
    sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
  })

  registerRoute('/weixin/logout', async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, code: 'method-not-allowed' })
      return
    }
    logoutWeixin()
    sendJson(response, 200, { ok: true })
  })

  /**
   * Compose the full settings-page state.
   */
  const statePayload = () => {
    const inbound = settings.inbound
    const mode = inbound.mode === 'longlink' ? 'longlink' : 'callback'
    const warnings = []
    if (mode === 'callback') {
      if (inbound.enabled === true && (inbound.token === '' || inbound.encodingAESKey === '')) {
        warnings.push('已启用监听但还没填 Token / EncodingAESKey，微信回调会被拒绝')
      }
      if (inbound.enabled === true && inbound.plainHookSecret === '') {
        warnings.push('已启用监听但没设置明文 hook 密钥，/hook 入口关闭')
      }
      if (inbound.enabled === true && inbound.host !== '127.0.0.1' && inbound.host !== 'localhost' && inbound.host !== '::1') {
        warnings.push('监听地址不是回环地址，回调端口会暴露在局域网')
      }
      if (inbound.publicUrl !== '' && !/^https:\/\//i.test(inbound.publicUrl)) {
        warnings.push('公网回调地址不是 https，企业微信会拒绝该回调')
      }
    } else if (inbound.enabled === true && (inbound.longlink.botId === '' || inbound.longlink.secret === '')) {
      warnings.push('长连接模式缺少 BotID / Secret，无法连接企业微信')
    }
    if (inbound.autoForward === true && inbound.enabled !== true) {
      warnings.push('已开启自动转发但入站未启用，不会收到微信消息')
    }
    if (inbound.autoForward === true && mode === 'callback' && settings.webhook.key.trim() === '') {
      warnings.push('已开启自动转发但没有群机器人 key：只有带 response_url 的会话能收到回答')
    }
    if (inbound.weixin.enabled === true && inbound.weixin.botToken === '') {
      warnings.push('个人微信通道已启用但还没登录，请在设置页扫码登录')
    }
    return {
      ok: true,
      config: settings,
      runtime: {
        mode,
        listener: { ...listenerState },
        longlink: {
          ...longlinkState,
          lastChat: lastChat === null || lastChat.kind !== 'longlink' ? null : {
            chatId: maskId(lastChat.chatId),
            chatType: lastChat.chatType,
            minutesAgo: Math.round((Date.now() - lastChat.at) / 60000),
          },
        },
        weixin: {
          ...weixinState,
          enabled: inbound.weixin.enabled === true,
          tokenSet: inbound.weixin.botToken !== '',
          botId: inbound.weixin.botToken === '' ? '' : maskId(String(inbound.weixin.botToken).split(':')[0] ?? ''),
          lastChat: lastChat === null || lastChat.kind !== 'weixin' ? null : {
            toUserId: maskId(lastChat.toUserId),
            minutesAgo: Math.round((Date.now() - lastChat.at) / 60000),
          },
          login: weixinLogin === null ? null : {
            status: weixinLogin.status,
            qrUrl: weixinLogin.qrUrl,
            startedAt: weixinLogin.startedAt,
            error: weixinLogin.error ?? null,
          },
        },
        counters: { ...counters },
        lastError,
        lastSend,
        warnings,
        inbox: inbox.slice(-40).reverse().map((entry) => ({
          from: entry.from,
          chatId: entry.chatId,
          chatType: entry.chatType,
          msgType: entry.msgType,
          content: entry.content,
          receivedAt: entry.receivedAt,
          source: entry.source,
        })),
        events: events.slice(0, 40),
        sessions: [...sessions.entries()].map(([chatKey, value]) => ({
          chatKey,
          sessionId: value.sessionId,
          minutesAgo: Math.round((Date.now() - value.at) / 60000),
        })),
        localCallbackUrl: listenerState.running
          ? `http://${listenerState.host === '0.0.0.0' ? '127.0.0.1' : listenerState.host}:${listenerState.port}${listenerState.path}`
          : '',
        publicUrl: inbound.publicUrl,
        autoForwardAvailable: ctx.get('sessionController') !== undefined,
      },
    }
  }

  // ---- tools ------------------------------------------------------------

  ctx.effect(() => ctx.tools.register({
    name: 'wechat_send',
    description: [
      'Send one message to the configured Enterprise WeChat (企业微信) group robot.',
      'Use it to push results, notifications, or answers to the WeChat group. Prefer markdown for structured output; both text and markdown are capped at 2048 bytes (longer content is truncated and flagged).',
      'Without a webhook key the message goes through the live WeChat long connection to the most recent conversation when connected; otherwise it is only written to the plugin log and the result reports mode "logged".',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Plain text content. Mutually exclusive with markdown; markdown wins when both are set.' },
        markdown: { type: 'string', description: 'Markdown content (bold, links, lists, quotes). Wins over text when both are set.' },
        atMobiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Mobile numbers to mention. Applies to plain text messages only.',
        },
        atAll: { type: 'boolean', description: 'Mention everyone. Applies to plain text messages only.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          mode: { type: 'string' },
          errcode: { type: 'number' },
          errmsg: { type: 'string' },
          truncated: { type: 'boolean' },
          note: { type: 'string' },
        },
      },
      render(_args, value) {
        const label = value !== null && typeof value === 'object' && typeof value.mode === 'string' ? value.mode : 'sent'
        const text = label === 'logged'
          ? '消息已写入本地日志（没有可用的微信通道）'
          : label === 'longlink'
            ? '消息已通过企业微信长连接发送到最近的会话'
            : label === 'weixin'
              ? '消息已通过个人微信通道发送到最近的会话'
              : '消息已发送到企业微信群机器人'
        const extra = value !== null && typeof value === 'object' && value.truncated === true ? '，内容超长已截断' : ''
        return [{ type: 'text', text: text + extra }]
      },
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      try {
        return await sendMessage(input)
      } catch (error) {
        recordError('tool wechat_send', error)
        throw new Error(describe(error))
      }
    },
  }), 'wechat-bridge: wechat_send tool')

  ctx.effect(() => ctx.tools.register({
    name: 'wechat_inbox',
    description: 'Read recent messages received by this plugin from WeChat: messages a human sent to the connected WeCom smart robot, or messages POSTed to the local hook. Newest first. Use it to answer people who wrote to the robot.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'How many recent messages to return, 1-50. Defaults to 10.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string' },
                chatId: { type: 'string' },
                msgType: { type: 'string' },
                content: { type: 'string' },
                receivedAt: { type: 'number' },
                source: { type: 'string' },
              },
            },
          },
        },
      },
      render(_args, value) {
        const items = value !== null && typeof value === 'object' && Array.isArray(value.messages) ? value.messages : []
        if (items.length === 0) return [{ type: 'text', text: '没有收到微信消息。' }]
        const lines = items.map((item, index) => {
          const time = new Date(item.receivedAt).toLocaleString('zh-CN', { hour12: false })
          return `${index + 1}. [${time}] ${item.from || '未知发送者'}: ${item.content}`
        })
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const limit = Math.max(1, Math.min(50, Number(input.limit) || 10))
      return { ok: true, messages: inbox.slice(-limit).reverse() }
    },
  }), 'wechat-bridge: wechat_inbox tool')

  // Start the selected inbound transport (if enabled) with the stored
  // settings, and stop it when this plugin unloads.
  startInbound()
  ctx.effect(() => () => {
    stopWeixinLogin()
    stopWeixin()
    stopLonglink()
    void stopListener()
  }, 'wechat-bridge: inbound teardown')
}

// ---- module helpers -----------------------------------------------------

/**
 * Read the stored settings, falling back to defaults on any problem.
 */
function loadConfig() {
  try {
    if (!existsSync(CONFIG_PATH)) return cloneConfig(DEFAULT_CONFIG)
    // A hand-edited file may carry a UTF-8 BOM; JSON.parse rejects it.
    const stored = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
    return sanitizeConfig(mergeConfig(DEFAULT_CONFIG, stored))
  } catch {
    return cloneConfig(DEFAULT_CONFIG)
  }
}

/**
 * Persist settings atomically.
 * @param config settings to store.
 */
function saveConfig(config) {
  mkdirSync(DATA_DIR, { recursive: true })
  const temporary = CONFIG_PATH + '.tmp'
  writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', 'utf8')
  renameSync(temporary, CONFIG_PATH)
}

/**
 * Describe a listen failure in terms the settings page can show.
 * @param error listen failure.
 * @param host configured host.
 * @param port configured port.
 */
function describeListenError(error, host, port) {
  const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
  if (code === 'EADDRINUSE') return `端口 ${port} 已被其他程序占用，请换一个端口`
  if (code === 'EACCES') return `没有权限监听端口 ${port}，请换一个 1024 以上的端口`
  if (code === 'EADDRNOTAVAIL') return `监听地址 ${host} 不可用，请改成 127.0.0.1`
  return describe(error)
}

/**
 * Restore the recent inbound messages kept by the previous run.
 * @returns normalized inbox entries, oldest first.
 */
function loadInbox() {
  try {
    if (!existsSync(INBOX_PATH)) return []
    const parsed = JSON.parse(readFileSync(INBOX_PATH, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item) => item !== null && typeof item === 'object' && typeof item.content === 'string')
      .slice(-MAX_INBOX)
      // A response_url is one-time and short-lived; never reuse a stored one.
      .map((item) => ({ ...item, responseUrl: '' }))
  } catch {
    return []
  }
}

/**
 * Persist the recent inbound messages, without the one-time response URLs.
 * @param inbox current in-memory inbox.
 */
function persistInbox(inbox) {
  try {
    const stored = inbox.map((item) => {
      const { responseUrl, longlink, ...rest } = item
      void responseUrl
      void longlink
      return rest
    })
    writeFileSync(INBOX_PATH, JSON.stringify(stored) + '\n', 'utf8')
  } catch {
    // Persistence is a convenience; delivery must keep working without it.
  }
}

/**
 * Deep-merge a partial stored config over the defaults.
 * @param base defaults.
 * @param patch stored or submitted values.
 */
function mergeConfig(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return cloneConfig(base)
  const out = cloneConfig(base)
  for (const key of Object.keys(base)) {
    if (patch[key] === undefined) continue
    if (base[key] !== null && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      out[key] = mergeConfig(base[key], patch[key])
    } else {
      out[key] = patch[key]
    }
  }
  return out
}

/**
 * Validate and normalize stored settings.
 * @param input merged config.
 * @returns normalized config.
 */
function sanitizeConfig(input) {
  const config = cloneConfig(DEFAULT_CONFIG)
  const webhook = input.webhook ?? {}
  config.webhook.key = text(webhook.key, 400)
  config.webhook.defaultAtMobiles = Array.isArray(webhook.defaultAtMobiles)
    ? webhook.defaultAtMobiles.filter((item) => typeof item === 'string').slice(0, 20).map((item) => item.trim()).filter((item) => item !== '')
    : []
  config.webhook.defaultAtAll = webhook.defaultAtAll === true

  const inbound = input.inbound ?? {}
  config.inbound.enabled = inbound.enabled === true
  config.inbound.mode = inbound.mode === 'longlink' ? 'longlink' : 'callback'
  config.inbound.host = text(inbound.host, 120) || '127.0.0.1'
  const port = Number(inbound.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BridgeError('config/port', '监听端口必须是 1-65535 之间的整数')
  }
  config.inbound.port = port
  config.inbound.path = normalizePath(inbound.path)
  config.inbound.publicUrl = text(inbound.publicUrl, 1024)
  config.inbound.token = text(inbound.token, 200)
  config.inbound.encodingAESKey = text(inbound.encodingAESKey, 200)
  if (config.inbound.encodingAESKey !== '' && config.inbound.encodingAESKey.length !== 43) {
    throw new BridgeError('config/aes-key', 'EncodingAESKey 必须是 43 个字符')
  }
  if (config.inbound.encodingAESKey !== '') {
    try {
      aesKeyOf(config.inbound.encodingAESKey)
    } catch (error) {
      throw new BridgeError('config/aes-key', 'EncodingAESKey 不是合法的 Base64 字符序列', error)
    }
  }
  config.inbound.receiveId = text(inbound.receiveId, 200)
  config.inbound.plainHookSecret = text(inbound.plainHookSecret, 200)
  const longlink = inbound.longlink !== null && typeof inbound.longlink === 'object' ? inbound.longlink : {}
  config.inbound.longlink = {
    botId: text(longlink.botId, 200),
    secret: text(longlink.secret, 200),
    wsUrl: normalizeWsUrl(text(longlink.wsUrl, 300)),
  }
  const weixin = inbound.weixin !== null && typeof inbound.weixin === 'object' ? inbound.weixin : {}
  config.inbound.weixin = {
    enabled: weixin.enabled === true,
    botToken: text(weixin.botToken, 400),
    baseUrl: normalizeIlinkBaseUrl(text(weixin.baseUrl, 300)),
  }
  config.inbound.autoForward = inbound.autoForward === true
  config.inbound.workspacePath = text(inbound.workspacePath, 1024)
  config.inbound.ackOnReceive = inbound.ackOnReceive === true
  config.inbound.replyViaResponseUrl = inbound.replyViaResponseUrl !== false
  const reuse = Number(inbound.reuseSessionMinutes)
  config.inbound.reuseSessionMinutes = Number.isFinite(reuse) ? Math.min(1440, Math.max(1, Math.floor(reuse))) : 120
  return config
}

/** Deep clone the settings object. */
function cloneConfig(config) {
  return JSON.parse(JSON.stringify(config))
}

/**
 * Trimmed, length-bounded string.
 * @param value unknown input.
 * @param max maximum length.
 */
function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * Normalize one callback path.
 * @param value configured path.
 */
function normalizePath(value) {
  const raw = text(value, 200) || '/wecom'
  const withSlash = raw.startsWith('/') ? raw : '/' + raw
  return withSlash.replace(/\/+$/, '') || '/wecom'
}

/**
 * Validate the long-connection endpoint. `ws://` is only allowed for loopback
 * addresses so the protocol test server can be used without TLS.
 * @param value configured WebSocket URL.
 */
function normalizeWsUrl(value) {
  const raw = text(value, 300) || DEFAULT_LONG_LINK_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new BridgeError('config/ws-url', '长连接地址不是合法 URL', error)
  }
  if (parsed.protocol === 'wss:') return raw
  if (parsed.protocol === 'ws:') {
    const host = parsed.hostname
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return raw
    throw new BridgeError('config/ws-url', '长连接地址必须是 wss://（只有本机测试可用 ws://）')
  }
  throw new BridgeError('config/ws-url', '长连接地址必须以 wss:// 开头')
}

/**
 * Validate the personal-WeChat iLink API origin.
 * @param value configured base URL.
 */
function normalizeIlinkBaseUrl(value) {
  const raw = text(value, 300) || DEFAULT_ILINK_BASE_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch (error) {
    throw new BridgeError('config/ilink-url', '个人微信接口地址不是合法 URL', error)
  }
  const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '::1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new BridgeError('config/ilink-url', '个人微信接口地址必须是 https://（只有本机测试可用 http://）')
  }
  return raw.replace(/\/+$/, '')
}

/**
 * Build an AES key buffer from one EncodingAESKey.
 * @param encodingAESKey 43-character key.
 */
function aesKeyOf(encodingAESKey) {
  const key = Buffer.from(encodingAESKey + '=', 'base64')
  if (key.length !== 32) throw new BridgeError('aes-key', 'EncodingAESKey 解码后不是 32 字节')
  return key
}

/**
 * WeCom message signature: SHA1 of the sorted token/timestamp/nonce/encrypt.
 * @param token callback token.
 * @param timestamp request timestamp.
 * @param nonce request nonce.
 * @param encrypt encrypted payload.
 */
function signatureOf(token, timestamp, nonce, encrypt) {
  return createHash('sha1')
    .update([String(token), String(timestamp), String(nonce), String(encrypt)].sort().join(''))
    .digest('hex')
}

/**
 * Decrypt one WeCom AES payload.
 * @param encodingAESKey 43-character EncodingAESKey.
 * @param encrypt base64 ciphertext.
 * @returns decrypted message and receive id.
 */
function decryptWecom(encodingAESKey, encrypt) {
  const key = aesKeyOf(encodingAESKey)
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  decipher.setAutoPadding(false)
  const padded = Buffer.concat([decipher.update(Buffer.from(encrypt, 'base64')), decipher.final()])
  const plain = unpadPkcs7(padded)
  if (plain.length < 20) throw new BridgeError('decrypt/short', '解密结果长度不足')
  const messageLength = plain.readUInt32BE(16)
  if (messageLength <= 0 || 20 + messageLength > plain.length) throw new BridgeError('decrypt/length', '解密结果中的消息长度非法')
  return {
    message: plain.subarray(20, 20 + messageLength).toString('utf8'),
    receiveId: plain.subarray(20 + messageLength).toString('utf8'),
  }
}

/**
 * Encrypt one WeCom plaintext; used by the self-test and passive replies.
 * @param encodingAESKey 43-character EncodingAESKey.
 * @param message plaintext message.
 * @param receiveId receive id appended to the plaintext.
 */
function encryptWecom(encodingAESKey, message, receiveId) {
  const key = aesKeyOf(encodingAESKey)
  const body = Buffer.from(message, 'utf8')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length, 0)
  const plain = padPkcs7(Buffer.concat([randomBytes(16), length, body, Buffer.from(receiveId, 'utf8')]))
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64')
}

/**
 * Build the encrypted smart-robot passive-reply envelope.
 * @param encodingAESKey 43-character EncodingAESKey.
 * @param token callback token.
 * @param reply plain reply message object.
 * @param nonce nonce from the callback URL.
 * @param receiveId receive id (empty string for smart robots).
 */
function buildEncryptedReply(encodingAESKey, token, reply, nonce, receiveId) {
  const timestamp = Math.floor(Date.now() / 1000)
  const encrypt = encryptWecom(encodingAESKey, JSON.stringify(reply), receiveId)
  return {
    encrypt,
    msgsignature: signatureOf(token, timestamp, nonce, encrypt),
    timestamp,
    nonce,
  }
}

/**
 * Build the encrypted self-built-app passive-reply XML.
 * @param encodingAESKey 43-character EncodingAESKey.
 * @param token callback token.
 * @param reply plain reply message XML body.
 * @param nonce nonce from the callback URL.
 * @param receiveId receive id (the CorpID for a self-built app).
 */
function buildXmlReply(encodingAESKey, token, reply, nonce, receiveId) {
  const timestamp = Math.floor(Date.now() / 1000)
  const encrypt = encryptWecom(encodingAESKey, reply, receiveId)
  const signature = signatureOf(token, timestamp, nonce, encrypt)
  return '<xml>'
    + `<Encrypt><![CDATA[${encrypt}]]></Encrypt>`
    + `<MsgSignature><![CDATA[${signature}]]></MsgSignature>`
    + `<TimeStamp>${timestamp}</TimeStamp>`
    + `<Nonce><![CDATA[${nonce}]]></Nonce>`
    + '</xml>'
}

/**
 * Remove PKCS#7 padding from one buffer.
 * @param buffer padded buffer.
 */
function unpadPkcs7(buffer) {
  const last = buffer[buffer.length - 1]
  if (last === undefined || last < 1 || last > 32 || last > buffer.length) throw new BridgeError('decrypt/padding', 'PKCS#7 填充非法')
  return buffer.subarray(0, buffer.length - last)
}

/**
 * Apply PKCS#7 padding to one buffer.
 * @param buffer unpadded buffer.
 */
function padPkcs7(buffer) {
  const size = 32 - (buffer.length % 32)
  return Buffer.concat([buffer, Buffer.alloc(size, size)])
}

/**
 * Extract the encrypted payload from an XML or JSON callback body.
 * @param body raw request body text.
 */
function extractEncrypt(body) {
  const trimmed = body.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.encrypt === 'string') return parsed.encrypt
      return ''
    } catch {
      return ''
    }
  }
  return xmlField(trimmed, 'Encrypt') ?? ''
}

/**
 * Read one XML field, accepting CDATA.
 * @param xml XML text.
 * @param name field name.
 */
function xmlField(xml, name) {
  const pattern = new RegExp('<' + name + '>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + name + '>')
  const match = pattern.exec(xml)
  return match === null ? undefined : match[1].trim()
}

/**
 * Normalize a decrypted WeCom callback payload.
 * @param payload decrypted JSON or XML message.
 */
function normalizeWecomMessage(payload) {
  const trimmed = payload.trim()
  let json = null
  if (trimmed.startsWith('{')) {
    try {
      json = JSON.parse(trimmed)
    } catch {
      json = null
    }
  }
  if (json !== null && typeof json === 'object' && !Array.isArray(json)) {
    // 智能机器人 API 模式: JSON with from/chatinfo fields.
    const from = json.from !== null && typeof json.from === 'object'
      ? (typeof json.from.userid === 'string' ? json.from.userid : (typeof json.from.userId === 'string' ? json.from.userId : ''))
      : (typeof json.from === 'string' ? json.from : '')
    const textNode = json.text !== null && typeof json.text === 'object' ? json.text : undefined
    const rawContent = typeof textNode?.content === 'string'
      ? textNode.content
      : (typeof json.content === 'string' ? json.content : '')
    const chatType = typeof json.chattype === 'string'
      ? json.chattype
      : (typeof json.chatType === 'string' ? json.chatType : '')
    return {
      from,
      to: '',
      chatId: typeof json.chatid === 'string' ? json.chatid : (typeof json.chatId === 'string' ? json.chatId : ''),
      chatType,
      msgType: typeof json.msgtype === 'string' ? json.msgtype : 'text',
      content: chatType === 'group' ? stripRobotMention(rawContent) : rawContent,
      msgId: typeof json.msgid === 'string' ? json.msgid : (typeof json.msgId === 'string' ? json.msgId : ''),
      agentId: typeof json.aibotid === 'string' ? json.aibotid : '',
      responseUrl: typeof json.response_url === 'string' ? json.response_url : (typeof json.responseUrl === 'string' ? json.responseUrl : ''),
      receivedAt: Date.now(),
    }
  }
  // Self-built app (XML).
  return {
    from: xmlField(trimmed, 'FromUserName') ?? '',
    to: xmlField(trimmed, 'ToUserName') ?? '',
    chatId: '',
    chatType: 'single',
    msgType: xmlField(trimmed, 'MsgType') ?? 'text',
    content: xmlField(trimmed, 'Content') ?? '',
    msgId: xmlField(trimmed, 'MsgId') ?? '',
    agentId: xmlField(trimmed, 'AgentID') ?? '',
    responseUrl: '',
    receivedAt: Date.now(),
  }
}

/**
 * Drop the leading `@RobotName` mention that a WeCom group message carries.
 * @param content raw message text.
 */
function stripRobotMention(content) {
  return content.replace(/^@[^\s@]+\s+/u, '')
}

/**
 * Compose the user prompt that carries one WeChat message into a Session.
 * @param message normalized inbound message.
 */
function renderPrompt(message) {
  const sender = message.from === '' ? '未知发送者' : message.from
  const chat = message.chatId === '' ? '' : `（会话 ${message.chatId}）`
  return `[微信消息] 来自 ${sender}${chat}：\n${message.content}\n\n（这是微信自动转发消息：直接写出你的回答即可，插件会自动把它发回微信；不要调用 wechat_send 工具，否则会重复发送。）`
}

/**
 * Pull the last assistant text out of a Session history window.
 * @param records session history records.
 */
function extractReply(records) {
  if (!Array.isArray(records)) return ''
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const entry = records[index]
    if (entry === null || typeof entry !== 'object' || entry.type !== 'event') continue
    const event = entry.event
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
    const data = event.data
    const message = data !== null && typeof data === 'object' ? data.message : undefined
    const content = message !== null && typeof message === 'object' && Array.isArray(message.content) ? message.content : []
    const textValue = content
      .filter((block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (textValue !== '') return textValue
  }
  return ''
}

/**
 * Read a bounded request body.
 * @param request incoming request.
 * @param limit maximum bytes.
 */
function readBody(request, limit) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = []
    let size = 0
    let settled = false
    const settle = (error, value) => {
      if (settled) return
      settled = true
      if (error !== undefined) rejectPromise(error)
      else resolvePromise(value)
    }
    request.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        settle(new BridgeError('body/too-large', '请求体过大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => settle(undefined, Buffer.concat(chunks)))
    request.on('error', (error) => settle(error))
  })
}

/**
 * Write one JSON response without throwing on a dead socket.
 * @param response outgoing response.
 * @param status HTTP status.
 * @param body JSON body.
 */
function sendJson(response, status, body) {
  if (response.writableEnded || response.destroyed) return
  try {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    response.end(JSON.stringify(body))
  } catch {
    response.destroy?.()
  }
}

/**
 * Write one plain-text response.
 * @param response outgoing response.
 * @param status HTTP status.
 * @param body body text.
 * @param headers extra response headers.
 */
function respondText(response, status, body, headers = {}) {
  if (response.writableEnded || response.destroyed) return
  try {
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers })
    response.end(body)
  } catch {
    response.destroy?.()
  }
}

/**
 * Write one JSON response.
 * @param response outgoing response.
 * @param status HTTP status.
 * @param body JSON body.
 */
function respondJson(response, status, body) {
  respondText(response, status, JSON.stringify(body), { 'content-type': 'application/json; charset=utf-8' })
}

/**
 * Split text into at most `maxChunks` pieces that each fit `maxBytes` of UTF-8.
 * @param value input text.
 * @param maxBytes byte budget per piece.
 * @param maxChunks piece count ceiling.
 */
function splitText(value, maxBytes, maxChunks) {
  const pieces = []
  let rest = value
  while (rest !== '' && pieces.length < maxChunks) {
    if (Buffer.byteLength(rest, 'utf8') <= maxBytes) {
      pieces.push(rest)
      rest = ''
      break
    }
    let low = 1
    let high = rest.length
    let best = 1
    while (low <= high) {
      const middle = (low + high) >> 1
      if (Buffer.byteLength(rest.slice(0, middle), 'utf8') <= maxBytes) {
        best = middle
        low = middle + 1
      } else {
        high = middle - 1
      }
    }
    pieces.push(rest.slice(0, best))
    rest = rest.slice(best)
  }
  if (rest !== '' && pieces.length > 0) pieces[pieces.length - 1] += '…'
  return pieces
}

/**
 * Pull the plain text out of one robot payload, for transports that need text.
 * @param payload robot message body.
 */
function extractPayloadText(payload) {
  if (payload === null || typeof payload !== 'object') return ''
  if (payload.msgtype === 'text' && payload.text !== null && typeof payload.text === 'object' && typeof payload.text.content === 'string') {
    return payload.text.content
  }
  if (payload.msgtype === 'markdown' && payload.markdown !== null && typeof payload.markdown === 'object' && typeof payload.markdown.content === 'string') {
    return payload.markdown.content
  }
  return ''
}

/**
 * Clamp one string to a UTF-8 byte budget on a character boundary.
 * @param value input text.
 * @param maxBytes byte budget.
 */
function clampBytes(value, maxBytes) {
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.length <= maxBytes) return { text: value, truncated: false }
  const keep = buffer.subarray(0, maxBytes - 3)
  const text = keep.toString('utf8').replace(/\uFFFD+$/, '')
  return { text: text + '...', truncated: true }
}

/**
 * Describe one unknown failure for host diagnostics.
 * @param error caught value.
 */
function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Mask one identifier for the settings page: keep a short prefix only.
 * @param value identifier such as a BotID.
 */
function maskId(value) {
  const raw = typeof value === 'string' ? value : ''
  if (raw.length <= 10) return raw
  return raw.slice(0, 6) + '…' + raw.slice(-4)
}

/**
 * Local IANA time zone, offered to the Session prompt admission.
 */
function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}
