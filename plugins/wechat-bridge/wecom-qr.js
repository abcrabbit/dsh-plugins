/**
 * Enterprise WeChat "scan to create smart robot" flow.
 *
 * WeCom exposes a public quick-create flow used by third-party agents:
 *   1. GET https://work.weixin.qq.com/ai/qc/generate?source=<tag>
 *      -> { data: { scode, auth_url } }
 *   2. Show `auth_url` (or the /ai/qc/gen page) as a QR code and let the user
 *      scan it with the WeCom mobile app; the app asks to create the AI Bot.
 *   3. Poll https://work.weixin.qq.com/ai/qc/query_result?scode=<scode>
 *      until { data: { status: "success", bot_info: { botid, secret } } }.
 *
 * The helper mirrors what Hermes Agent does in `qr_scan_for_bot_info`, but the
 * bridge only performs the HTTP part: the settings page opens the QR page and
 * polls this module through the authenticated host routes.
 */

/** Quick-create endpoint that mints a short-lived scan session. */
const QR_GENERATE_URL = 'https://work.weixin.qq.com/ai/qc/generate'
/** Poll endpoint for that scan session. */
const QR_QUERY_URL = 'https://work.weixin.qq.com/ai/qc/query_result'
/** Page that renders the QR code for desktop users. */
const QR_PAGE_URL = 'https://work.weixin.qq.com/ai/qc/gen'
/** Attribution tag WeCom records for this integration. */
const QR_SOURCE = 'dsh-wechat-bridge'
/** One page load / one poll must not hang the settings page. */
const HTTP_TIMEOUT_MS = 15000

/** Failure with a stable code for the settings page. */
class QrError extends Error {
  /**
   * @param code stable failure code.
   * @param message host-side detail.
   * @param cause underlying failure.
   */
  constructor(code, message, cause) {
    super(message === undefined ? code : message)
    this.name = 'QrError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * Request one scan session.
 * @param options attribution tag and cancellation.
 * @returns scan session details.
 */
export async function requestQrCode(options = {}) {
  const source = typeof options.source === 'string' && options.source !== '' ? options.source : QR_SOURCE
  const url = `${QR_GENERATE_URL}?source=${encodeURIComponent(source)}`
  let response
  try {
    response = await fetch(url, {
      headers: { 'user-agent': 'DSH-WeChat-Bridge/0.1' },
      signal: options.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw new QrError('qr/network', `无法连接企业微信二维码接口：${describe(error)}`, error)
  }
  if (!response.ok) throw new QrError('qr/http', `企业微信二维码接口返回 HTTP ${response.status}`)
  let body = null
  try {
    body = await response.json()
  } catch (error) {
    throw new QrError('qr/bad-json', '企业微信二维码接口返回非 JSON', error)
  }
  const data = body !== null && typeof body === 'object' ? body.data : null
  const scode = data !== null && typeof data === 'object' && typeof data.scode === 'string' ? data.scode.trim() : ''
  const authUrl = data !== null && typeof data === 'object' && typeof data.auth_url === 'string' ? data.auth_url.trim() : ''
  if (scode === '' || authUrl === '') {
    throw new QrError('qr/bad-data', '企业微信没有返回二维码会话（scode/auth_url 为空）')
  }
  return {
    scode,
    authUrl,
    pageUrl: `${QR_PAGE_URL}?source=${encodeURIComponent(source)}&scode=${encodeURIComponent(scode)}`,
    source,
  }
}

/**
 * Poll one scan session once.
 * @param scode session id from {@link requestQrCode}.
 * @param options cancellation.
 * @returns normalized status; `success` carries the bot credentials.
 */
export async function queryQrResult(scode, options = {}) {
  const url = `${QR_QUERY_URL}?scode=${encodeURIComponent(scode)}`
  let response
  try {
    response = await fetch(url, {
      headers: { 'user-agent': 'DSH-WeChat-Bridge/0.1' },
      signal: options.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw new QrError('qr/network', `无法查询扫码状态：${describe(error)}`, error)
  }
  if (!response.ok) throw new QrError('qr/http', `扫码状态接口返回 HTTP ${response.status}`)
  let body = null
  try {
    body = await response.json()
  } catch (error) {
    throw new QrError('qr/bad-json', '扫码状态接口返回非 JSON', error)
  }
  const data = body !== null && typeof body === 'object' ? body.data : null
  const rawStatus = data !== null && typeof data === 'object' && typeof data.status === 'string' ? data.status.toLowerCase() : ''
  if (rawStatus === 'success') {
    const bot = data.bot_info !== null && typeof data.bot_info === 'object' ? data.bot_info : {}
    const botId = typeof bot.botid === 'string' ? bot.botid : (typeof bot.bot_id === 'string' ? bot.bot_id : '')
    const secret = typeof bot.secret === 'string' ? bot.secret : ''
    if (botId !== '' && secret !== '') {
      return { status: 'success', botId, secret, rawStatus }
    }
    return { status: 'failed', rawStatus, message: '扫码成功但企业微信没有返回 BotID/Secret' }
  }
  if (rawStatus === 'init' || rawStatus === 'scan' || rawStatus === 'scaned' || rawStatus === 'pending' || rawStatus === '') {
    return { status: 'pending', rawStatus: rawStatus === '' ? 'init' : rawStatus }
  }
  return { status: 'failed', rawStatus, message: `扫码未完成（状态 ${rawStatus}），请重试或手动填写` }
}

/** Describe an unknown failure for host diagnostics. */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}
