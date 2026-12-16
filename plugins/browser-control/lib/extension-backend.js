/**
 * Extension backend: controls the user's real browser through the MV3 extension
 * bridge instead of a plugin-launched Chromium.
 *
 * Tabs, cross-origin frames, DOM inspection, and JS actions go through
 * `chrome.scripting` inside the extension; real mouse/keyboard input, navigation
 * history, and screenshots go through `chrome.debugger` (CDP) on the controlled
 * tab, with JS fallbacks when another debugger (DevTools) already owns the tab.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ExtensionBridge } from './bridge.js'
import { KEY_MAP } from './browser.js'
import { findBrowserExecutable, launchBrowserWindow, sleep } from './chrome.js'

/** How long one action waits for the page to settle after a change. */
const SETTLE_CAP_MS = 400

/** Upper bound for a full-page screenshot height. */
const MAX_FULL_PAGE_HEIGHT = 16000

/**
 * Coerce one config number to a positive integer.
 * @param {unknown} value raw value.
 * @param {number} fallback default.
 * @returns {number} effective value.
 */
function positiveInteger(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.floor(number)
}

/** URL prefixes that cannot be scripted through chrome.scripting. */
const PROTECTED_TAB_PREFIXES = [
  'chrome://', 'chrome-extension://', 'edge://', 'about:', 'chrome-error://',
  'devtools://', 'view-source:', 'chrome-search://', 'chrome.google.com/webstore',
]

/**
 * Whether a controlled-tab URL can be driven by the extension.
 * @param {unknown} value tab URL.
 * @returns {boolean} true for about:blank and ordinary web/file pages.
 */
function isControllableTabUrl(value) {
  const url = typeof value === 'string' ? value : ''
  if (url === '' || url === 'about:blank') return true
  return !PROTECTED_TAB_PREFIXES.some((prefix) => url.startsWith(prefix) || url.includes(prefix))
}

/**
 * Resolve the extension-mode settings from the plugin config.
 * @param {Record<string, unknown>} [config] raw Loader row config.
 * @param {{ token: string }} identity bridge token.
 * @param {string} extensionDir extension package directory.
 * @returns {Record<string, any>} resolved settings.
 */
export function resolveExtensionSettings(config, identity, extensionDir) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return {
    mode: 'extension',
    bridgePort: positiveInteger(raw.bridgePort, 9334),
    token: identity.token,
    extensionDir,
    extensionConfigPath: join(extensionDir, 'bridge-config.json'),
    launchBrowser: raw.launchBrowser !== false,
    executablePath: typeof raw.executablePath === 'string' ? raw.executablePath.trim() : '',
    connectWaitMs: positiveInteger(raw.connectWaitMs, 30000),
    navigationTimeoutMs: positiveInteger(raw.navigationTimeoutMs, 30000),
    settleMs: positiveInteger(raw.settleMs, 350),
    maxSnapshotElements: positiveInteger(raw.maxSnapshotElements, 200),
    screenshotDir: typeof raw.screenshotDir === 'string' ? raw.screenshotDir.trim() : '',
  }
}

/**
 * Split a snapshot ref into its frame and per-frame element part.
 * @param {unknown} ref ref such as `e4` or `f3:e4`.
 * @returns {{ frameId: number, local: string } | null} parsed ref.
 */
function parseRef(ref) {
  if (typeof ref !== 'string' || ref.trim() === '') return null
  const match = /^(?:f(\d+):)?(e\d+)$/i.exec(ref.trim())
  if (match === null) return null
  return { frameId: match[1] === undefined ? 0 : Number(match[1]), local: match[2] }
}

/** The user's real browser, driven through the extension bridge. */
export class ExtensionBackend {
  /**
   * @param {ReturnType<typeof resolveExtensionSettings>} settings resolved settings.
   * @param {{ workspaceDirectory?: () => string | undefined }} [hooks] host lookups.
   */
  constructor(settings, hooks = {}) {
    this.mode = 'extension'
    this.settings = settings
    this.hooks = hooks
    this.bridge = new ExtensionBridge({ port: settings.bridgePort, token: settings.token })
    /** @type {number | null} */
    this.tabId = null
    /** @type {Map<number, { url: string }>} */
    this.frameMap = new Map()
    /** @type {{ type: string, message: string, handledAt: number } | null} */
    this.lastDialog = null
    /** @type {boolean} */
    this.paused = false
    /** @type {boolean} */
    this.debuggerUnavailable = false
    /** @type {boolean} */
    this.disposed = false
    /** @type {number} */
    this.lastLaunchAt = 0
    /** @type {{ tabId: number, status: string, url: string, at: number } | null} */
    this.lastTabUpdate = null
    /** @type {ReturnType<typeof setInterval> | null} */
    this.heartbeatTimer = null
    /** @type {boolean} */
    this.heartbeatOnline = false
    this.bridge.on('cdp', (data) => this.#onCdpEvent(data))
    this.bridge.on('tab.updated', (data) => {
      if (data === null || typeof data !== 'object') return
      const tabId = data.tabId
      if (this.tabId !== null && tabId !== this.tabId) return
      this.lastTabUpdate = {
        tabId: Number(tabId),
        status: String(data.status ?? ''),
        url: String(data.url ?? ''),
        at: Date.now(),
      }
    })
    this.bridge.on('takeover', (data) => {
      const tabId = data !== null && typeof data === 'object' ? data.tabId : undefined
      if (tabId !== undefined && this.tabId !== null && tabId !== this.tabId) return
      this.paused = true
      this.tabId = null
      this.frameMap.clear()
    })
    this.bridge.on('disconnect', () => {
      this.debuggerUnavailable = false
    })
  }

  /** The pairing URL written into extension/bridge-config.json. */
  #pairingUrl() {
    return `ws://127.0.0.1:${this.bridge.port}/bridge?token=${encodeURIComponent(this.settings.token)}`
  }

  /**
   * Write the extension pairing config plus an online heartbeat. The extension
   * only opens a WebSocket while this heartbeat is fresh, so a closed or
   * restarting DSH no longer produces net::ERR_CONNECTION_REFUSED errors in
   * chrome://extensions.
   * @param {boolean} online whether the local bridge is currently serving.
   * @returns {boolean} whether the file was written.
   */
  #writeBridgeConfig(online) {
    try {
      const manifestPath = join(this.settings.extensionDir, 'manifest.json')
      if (!existsSync(manifestPath)) return false
      mkdirSync(this.settings.extensionDir, { recursive: true })
      writeFileSync(this.settings.extensionConfigPath, `${JSON.stringify({
        url: this.#pairingUrl(),
        online: online === true,
        heartbeatAt: Date.now(),
        pid: process.pid,
      }, null, 2)}\n`, 'utf8')
      this.heartbeatOnline = online === true
      return true
    } catch (error) {
      void error
      return false
    }
  }

  /** Start (or keep) the bridge heartbeat written to the extension config. */
  #startHeartbeat() {
    this.#writeBridgeConfig(true)
    if (this.heartbeatTimer !== null) return
    this.heartbeatTimer = setInterval(() => {
      this.#writeBridgeConfig(true)
    }, 15000)
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref()
  }

  /** Stop the heartbeat and tell the extension the bridge is offline. */
  #stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.heartbeatOnline) this.#writeBridgeConfig(false)
  }

  /**
   * Called once when the plugin loads: start the loopback bridge and announce
   * it in the extension config without waiting for a browser connection.
   * @returns {Promise<void>} resolves once the bridge started (or failed).
   */
  async ensureOnline() {
    if (this.disposed) return
    try {
      await this.bridge.start()
      this.#startHeartbeat()
    } catch (error) {
      void error
      this.#stopHeartbeat()
    }
  }

  /**
   * Connect the bridge and return browser facts.
   * @param {{ launch?: boolean }} [options] whether launching the browser is allowed.
   * @returns {Promise<Record<string, any>>} connection facts.
   */
  async ensure(options = {}) {
    if (this.disposed) throw new Error('浏览器控制插件已卸载')
    if (this.bridge.connected) {
      this.#startHeartbeat()
      return { connected: true, port: this.bridge.port, peerInfo: this.bridge.peerInfo }
    }
    await this.bridge.start()
    this.#startHeartbeat()
    if (options.launch !== false && this.settings.launchBrowser && !this.bridge.connected) {
      this.#launchUserBrowser()
    }
    const connected = await this.bridge.waitForConnection(this.settings.connectWaitMs)
    if (!connected) {
      throw new Error(this.#setupHint())
    }
    return { connected: true, port: this.bridge.port, peerInfo: this.bridge.peerInfo }
  }

  /**
   * The install hint returned when the extension is not connected.
   * @returns {string} multi-line instruction.
   */
  #setupHint() {
    return [
      `浏览器扩展未连接（桥端口 ${this.settings.bridgePort}）。`,
      '在 Chrome 里安装并启用扩展后即可控制你真实浏览器中的标签页：',
      '1. 执行 browser action=setup 获取扩展目录和安装步骤；',
      '2. 打开 chrome://extensions，开启「开发者模式」；',
      '3. 点「加载已解压的扩展程序」，选择上面给出的 extension 目录；',
      '4. 扩展会自动连上桥（无需粘贴 token），然后重试本操作。',
    ].join('\n')
  }

  /** Launch the everyday browser once per minute at most. */
  #launchUserBrowser() {
    if (Date.now() - this.lastLaunchAt < 60000) return
    const executable = findBrowserExecutable(this.settings.executablePath)
    if (executable === '') return
    this.lastLaunchAt = Date.now()
    launchBrowserWindow(executable)
  }

  /**
   * Report the bridge, extension, and tab state without changing anything.
   * @returns {Promise<Record<string, any>>} status payload.
   */
  async status() {
    let bridgeError = ''
    try {
      await this.bridge.start()
      this.#startHeartbeat()
    } catch (error) {
      bridgeError = error instanceof Error ? error.message : String(error)
      this.#stopHeartbeat()
    }
    const connected = this.bridge.connected
    let tabs = []
    if (connected) {
      try {
        tabs = await this.#listTabs()
      } catch {
        tabs = []
      }
    }
    const controlled = tabs.find((tab) => tab.id === this.tabId) ?? null
    return {
      mode: 'extension',
      connected,
      port: this.bridge.port,
      bridgeError,
      peerInfo: this.bridge.peerInfo,
      tabs,
      controlledTab: controlled,
      paused: this.paused,
      lastDialog: this.lastDialog,
      debuggerUnavailable: this.debuggerUnavailable,
      extensionDir: this.settings.extensionDir,
      configPath: this.settings.extensionConfigPath,
      launchBrowser: this.settings.launchBrowser,
    }
  }

  /**
   * Start (or recover) control: connect the extension and claim a tab.
   * @returns {Promise<Record<string, any>>} status payload.
   */
  async start() {
    this.paused = false
    await this.ensure()
    await this.#tab()
    return await this.status()
  }

  /**
   * Write the pairing config the extension reads on startup, so no token has to
   * be copied by hand.
   * @returns {Promise<Record<string, any>>} setup facts.
   */
  async prepareSetup() {
    await this.bridge.start()
    this.#startHeartbeat()
    const url = this.#pairingUrl()
    const manifestPath = join(this.settings.extensionDir, 'manifest.json')
    const wroteConfig = this.#writeBridgeConfig(true)
    return {
      url,
      port: this.bridge.port,
      extensionDir: this.settings.extensionDir,
      configPath: this.settings.extensionConfigPath,
      wroteConfig,
      extensionPresent: existsSync(manifestPath),
      connected: this.bridge.connected,
      peerInfo: this.bridge.peerInfo,
    }
  }

  /**
   * Open the controlled tab's extension folder in the OS file manager.
   * @returns {string} the folder path.
   */
  extensionDirectory() {
    return this.settings.extensionDir
  }

  /**
   * List controllable tabs in a session-stable order.
   * @returns {Promise<Array<Record<string, any>>>} tabs with 1-based index.
   */
  async tabs() {
    await this.ensure()
    const raw = await this.#listTabs()
    const byId = new Map(raw.map((tab) => [tab.id, tab]))
    const order = this.#tabOrder.filter((id) => byId.has(id))
    for (const tab of raw) {
      if (!order.includes(tab.id)) order.push(tab.id)
    }
    this.#tabOrder = order
    return order.map((id, index) => {
      const tab = byId.get(id)
      return {
        index: index + 1,
        id: tab.id,
        title: tab.title,
        url: tab.url,
        active: tab.active === true || tab.id === this.tabId,
        controlled: tab.id === this.tabId,
      }
    })
  }

  /** @type {number[]} */
  #tabOrder = []

  /**
   * Raw tab list from the extension.
   * @returns {Promise<Array<Record<string, any>>>} tabs.
   */
  async #listTabs() {
    const result = await this.#call('tabs.list', {}, 10000)
    const tabs = Array.isArray(result?.tabs) ? result.tabs : []
    return tabs.filter((tab) => tab !== null && typeof tab === 'object' && Number.isInteger(tab.id))
  }

  /**
   * Round-trip one bridge request with a connection-aware error.
   * @param {string} op bridge operation.
   * @param {Record<string, unknown>} [args] operation arguments.
   * @param {number} [timeoutMs] reply budget.
   * @returns {Promise<any>} operation result.
   */
  async #call(op, args = {}, timeoutMs = 20000) {
    try {
      return await this.bridge.request(op, args, timeoutMs)
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      if (code === 'NOT_CONNECTED' || code === 'DISCONNECTED') {
        throw new Error(
          '浏览器扩展连接已断开。请确认 Chrome 仍在运行且扩展已启用，然后重试；'
          + '若是首次使用，先执行 browser action=setup。',
        )
      }
      const message = error instanceof Error ? error.message : String(error)
      if (/No tab with (given id|id)/i.test(message)) {
        this.tabId = null
        this.frameMap.clear()
        throw new Error('受控标签页已关闭；请重试，下一次操作会自动重新接管当前标签页')
      }
      throw error
    }
  }

  /**
   * The controlled tab, claiming the active tab when nothing is controlled yet.
   * @returns {Promise<number>} tab id.
   */
  async #tab() {
    await this.ensure()
    if (this.paused) {
      throw new Error(
        '用户已在页面上点击「停止」，控制权已被释放。请先询问用户是否继续；'
        + '用户同意后执行 browser action=start 重新接管。',
      )
    }
    if (this.tabId !== null) {
      try {
        const listed = await this.#call('frames.list', { tabId: this.tabId }, 8000)
        const tab = listed !== null && typeof listed === 'object' ? listed.tab : null
        if (tab !== null && tab !== undefined && isControllableTabUrl(tab.url)) return this.tabId
        // The controlled tab turned into a protected page (chrome://, error page,
        // extension page, ...): drop it so we can claim a usable tab below.
        const stale = this.tabId
        this.tabId = null
        this.frameMap.clear()
        this.#call('tab.release', { tabId: stale }, 3000).catch(() => {})
      } catch {
        this.tabId = null
        this.frameMap.clear()
      }
    }
    const tabs = await this.#listTabs()
    const candidate = tabs.find((tab) => tab.active === true) ?? tabs[0]
    if (candidate === undefined) {
      const created = await this.#call('tabs.create', { url: 'about:blank', active: true })
      const tabId = created?.tab?.id
      if (!Number.isInteger(tabId)) throw new Error('无法在浏览器中创建标签页')
      await this.#claim(tabId)
      return tabId
    }
    await this.#claim(candidate.id)
    return candidate.id
  }

  /**
   * Claim one tab for agent control.
   * @param {number} tabId tab to control.
   * @returns {Promise<void>} resolves once claimed.
   */
  async #claim(tabId) {
    const result = await this.#call('tab.claim', { tabId }, 15000)
    this.tabId = tabId
    this.frameMap.clear()
    this.lastDialog = null
    this.debuggerUnavailable = result?.debuggerAttached === false
  }

  /**
   * Send one CDP command on the controlled tab.
   * @param {string} method CDP method.
   * @param {Record<string, unknown>} [params] command parameters.
   * @param {number} [timeoutMs] reply budget.
   * @returns {Promise<any>} CDP result.
   */
  async #cdp(method, params = {}, timeoutMs = 15000) {
    if (this.debuggerUnavailable) {
      throw new Error('当前标签页的调试器被占用（可能打开了 DevTools），已改用页面脚本模式')
    }
    const tabId = await this.#tab()
    try {
      const result = await this.#call('cdp.send', { tabId, method, params }, timeoutMs)
      return result?.result ?? {}
    } catch (error) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      const message = error instanceof Error ? error.message : String(error)
      if (code === 'DEBUGGER_BUSY' || /Another debugger|attached/i.test(message)) {
        this.debuggerUnavailable = true
      }
      throw error
    }
  }

  /**
   * Run one injected operation in a frame.
   * @param {string} op operation name exposed by the extension.
   * @param {Record<string, unknown>} [arg] operation argument.
   * @param {{ frameId?: number, allFrames?: boolean, timeoutMs?: number, returnAll?: boolean }} [options] targeting.
   * @returns {Promise<any>} operation result (first result unless `returnAll`).
   */
  async #exec(op, arg = {}, options = {}) {
    const tabId = await this.#tab()
    const args = { tabId, op, arg }
    if (options.frameId !== undefined) args.frameId = options.frameId
    else if (options.allFrames !== false) args.allFrames = true
    const response = await this.#call('frame.exec', args, options.timeoutMs ?? 20000)
    const results = Array.isArray(response?.results) ? response.results : []
    if (options.returnAll === true) return results
    const first = results[0]
    if (first === undefined) {
      throw new Error(response?.error !== undefined ? String(response.error) : `${op} 在页面中没有返回结果`)
    }
    if (first.ok !== true) throw new Error(String(first.error ?? `${op} 执行失败`))
    return first.result
  }

  /**
   * Run one injected operation with the first frame id defaulting to the top.
   * @param {string} op operation name.
   * @param {Record<string, unknown>} arg operation argument.
   * @param {number} [frameId] target frame.
   * @param {number} [timeoutMs] budget.
   * @returns {Promise<any>} result.
   */
  async #execIn(op, arg, frameId = 0, timeoutMs) {
    return await this.#exec(op, arg, { frameId, timeoutMs })
  }

  /**
   * Page metadata from the top frame, or null when the page cannot be scripted.
   * @returns {Promise<Record<string, any> | null>} metadata.
   */
  async #meta() {
    try {
      const result = await this.#execIn('meta', {}, 0, 8000)
      return result !== null && typeof result === 'object' ? result : null
    } catch {
      return null
    }
  }

  /**
   * Wait until the top-frame URL differs from `previousUrl` and is loaded.
   * @param {string} previousUrl URL before navigation.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether the change was observed.
   */
  async #waitForUrlChange(previousUrl, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    let changed = false
    while (Date.now() < deadline) {
      await sleep(120)
      const meta = await this.#meta()
      if (meta === null || typeof meta.url !== 'string') continue
      if (meta.url !== previousUrl) changed = true
      if (changed && meta.readyState === 'complete') return true
    }
    return false
  }

  /**
   * Wait until the top frame reports `readyState === 'complete'`.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether the page finished loading.
   */
  async #waitForReady(timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await sleep(150)
      const meta = await this.#meta()
      if (meta !== null && meta.readyState === 'complete') return true
    }
    return false
  }

  /**
   * Navigate the controlled tab and wait for the load to settle.
   * @param {string} url target URL.
   * @returns {Promise<{ meta: Record<string, any> | null, loadTimedOut: boolean }>} page state.
   */
  async open(url) {
    if (typeof url !== 'string' || url.trim() === '') throw new Error('url 不能为空')
    if (/^javascript:/i.test(url.trim())) throw new Error('不接受 javascript: URL，请使用 eval 动作')
    const tabId = await this.#tab()
    const before = await this.#meta()
    const previousUrl = before !== null && typeof before.url === 'string' ? before.url : ''
    if (this.debuggerUnavailable) {
      const created = await this.#call('tabs.create', { url, active: true })
      const createdId = created?.tab?.id
      if (Number.isInteger(createdId)) await this.#claim(createdId)
      await this.#waitForUrlChange(previousUrl, this.settings.navigationTimeoutMs)
      await sleep(this.settings.settleMs)
      return { meta: await this.#meta(), loadTimedOut: false }
    }
    const navigation = this.#waitForUrlChange(previousUrl, this.settings.navigationTimeoutMs)
    await this.#call('tab.activate', { tabId }, 8000).catch(() => {})
    await this.#cdp('Page.navigate', { url })
    const didLoad = await navigation
    await sleep(this.settings.settleMs)
    return { meta: await this.#meta(), loadTimedOut: !didLoad }
  }

  /**
   * Reload the controlled tab.
   * @returns {Promise<{ meta: Record<string, any> | null, loadTimedOut: boolean }>} page state.
   */
  async reload() {
    await this.#tab()
    await this.#cdp('Page.reload', { ignoreCache: true })
    const ready = await this.#waitForReady(this.settings.navigationTimeoutMs)
    await sleep(this.settings.settleMs)
    return { meta: await this.#meta(), loadTimedOut: !ready }
  }

  /**
   * Move in the controlled tab's history.
   * @param {'back' | 'forward'} direction history direction.
   * @returns {Promise<{ meta: Record<string, any> | null, moved: boolean }>} page state.
   */
  async history(direction) {
    const tabId = await this.#tab()
    const before = await this.#meta()
    const previousUrl = before !== null && typeof before.url === 'string' ? before.url : ''
    const history = await this.#cdp('Page.getNavigationHistory')
    const entries = Array.isArray(history.entries) ? history.entries : []
    const index = Number(history.currentIndex)
    const target = direction === 'back' ? entries[index - 1] : entries[index + 1]
    if (target === undefined) {
      throw new Error(direction === 'back' ? '没有可后退的历史记录' : '没有可前进的历史记录')
    }
    await this.#call('tab.activate', { tabId }, 8000).catch(() => {})
    await this.#cdp('Page.navigateToHistoryEntry', { entryId: target.id })
    const moved = await this.#waitForUrlChange(previousUrl, Math.min(this.settings.navigationTimeoutMs, 10000))
    await sleep(this.settings.settleMs)
    return { meta: await this.#meta(), moved }
  }

  /**
   * Snapshot every frame: top-frame elements plus each iframe's elements, with
   * refs namespaced as `f<frameId>:eN` for frames other than the top.
   * @param {{ maxElements?: number, textChars?: number }} [options] bounds.
   * @returns {Promise<Record<string, any>>} snapshot payload.
   */
  async snapshot(options = {}) {
    const tabId = await this.#tab()
    const maxElements = options.maxElements ?? this.settings.maxSnapshotElements
    const textChars = options.textChars ?? 0
    let frameList = []
    try {
      const listed = await this.#call('frames.list', { tabId }, 10000)
      frameList = Array.isArray(listed?.frames) ? listed.frames : []
    } catch {
      frameList = []
    }
    if (frameList.length === 0) frameList = [{ frameId: 0, parentFrameId: -1, url: '', isTop: true }]
    const perFrameElements = Math.max(25, Math.ceil(maxElements / Math.max(1, Math.min(frameList.length, 6))))
    const perFrameText = textChars > 0 ? Math.max(200, Math.floor(textChars / Math.max(1, frameList.length))) : 0
    let results = []
    try {
      const response = await this.#call('frame.exec', {
        tabId,
        op: 'snapshot',
        arg: { maxElements: perFrameElements, textChars: perFrameText },
        allFrames: true,
      }, 30000)
      results = Array.isArray(response?.results) ? response.results : []
    } catch (error) {
      throw new Error(`读取页面快照失败: ${error instanceof Error ? error.message : String(error)}`)
    }
    const byFrame = new Map()
    for (const entry of results) {
      if (entry === null || typeof entry !== 'object') continue
      if (entry.ok === true && entry.result !== null && typeof entry.result === 'object') byFrame.set(entry.frameId, entry.result)
    }
    const top = byFrame.get(0) ?? byFrame.values().next().value ?? null
    if (top === null) throw new Error('无法读取页面：当前标签页可能不允许注入脚本（chrome:// 页面或受保护页面）')
    this.frameMap = new Map()
    const elements = []
    let matched = 0
    let shown = 0
    let truncated = false
    const headings = []
    if (Array.isArray(top.elements)) {
      elements.push(...top.elements)
      matched += Number(top.matched ?? top.elements.length)
      shown += Number(top.shown ?? top.elements.length)
      truncated = truncated || top.truncated === true
    }
    if (Array.isArray(top.headings)) headings.push(...top.headings)
    let text = typeof top.text === 'string' ? top.text : ''
    for (const [frameId, result] of byFrame) {
      if (frameId === 0) continue
      const info = frameList.find((frame) => frame.frameId === frameId)
      const label = String(info?.url ?? result.url ?? '')
      this.frameMap.set(frameId, { url: label })
      const frameElements = Array.isArray(result.elements) ? result.elements : []
      if (frameElements.length > 0) {
        elements.push(`[frame f${frameId}] ${label}`)
        for (const line of frameElements) elements.push(line.replace(/^- e(\d+)/, `- f${frameId}:e$1`))
        matched += Number(result.matched ?? frameElements.length)
        shown += frameElements.length
        truncated = truncated || result.truncated === true
      }
      if (Array.isArray(result.headings)) {
        for (const heading of result.headings) headings.push(`[f${frameId}] ${heading}`)
      }
      if (textChars > 0 && typeof result.text === 'string' && result.text !== '') {
        text += `${text === '' ? '' : '\n\n'}[frame f${frameId} ${label}]\n${result.text}`
      }
    }
    const meta = top
    return {
      url: typeof meta.url === 'string' ? meta.url : '',
      title: typeof meta.title === 'string' ? meta.title : '',
      readyState: typeof meta.readyState === 'string' ? meta.readyState : '',
      viewport: meta.viewport ?? { width: 0, height: 0 },
      scroll: meta.scroll ?? { y: 0, height: 0 },
      frames: Math.max(0, frameList.length - 1),
      framesIncluded: true,
      matched,
      shown,
      truncated,
      elements,
      headings,
      text,
    }
  }

  /**
   * Resolve a ref/selector target to its frame and per-frame address.
   * @param {{ ref?: string, selector?: string, frame?: number }} target tool target.
   * @returns {{ frameId: number, ref?: string, selector?: string }} resolved target.
   */
  #resolveTarget(target) {
    const parsed = parseRef(target.ref)
    if (parsed !== null) return { frameId: parsed.frameId, ref: parsed.local }
    if (typeof target.ref === 'string' && target.ref !== '') {
      throw new Error(`无法解析 ref "${target.ref}"。请使用 snapshot 返回的 e5 或 f3:e5 形式。`)
    }
    if (typeof target.selector !== 'string' || target.selector === '') {
      throw new Error('需要 ref（来自 snapshot）或 selector')
    }
    return {
      frameId: Number.isInteger(target.frame) && target.frame >= 0 ? target.frame : 0,
      selector: target.selector,
    }
  }

  /**
   * Raise the controlled tab's window (restoring it when minimized) and wait
   * until the page reports itself visible. Chromium drops CDP input and withholds
   * screenshot frames for a hidden tab, so real input needs this first.
   * @returns {Promise<boolean>} whether the page reports `visible`.
   */
  async #foreground() {
    const tabId = await this.#tab()
    try {
      await this.#call('tab.activate', { tabId }, 8000)
    } catch {}
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const meta = await this.#meta()
      if (meta !== null && meta.visibility === 'visible') return true
      await sleep(120)
    }
    return false
  }

  /**
   * After an action that may start a navigation (click, Enter), wait for it.
   *
   * The extension forwards `tabs.onUpdated`; if a `loading` update arrives within
   * a moment, the action navigated, so wait for the new document and only then
   * report page state. Without this the tool would describe the old page.
   * @param {string} previousUrl URL before the action.
   * @param {number} startedAt action start timestamp.
   * @returns {Promise<void>} resolves when the page is settled (or nothing navigated).
   */
  async #awaitPossibleNavigation(previousUrl, startedAt) {
    const loadingDeadline = Date.now() + 1200
    let navigated = false
    while (Date.now() < loadingDeadline) {
      const update = this.lastTabUpdate
      if (update !== null && update.at >= startedAt && (update.status === 'loading' || update.url !== previousUrl)) {
        navigated = true
        break
      }
      await sleep(75)
    }
    if (!navigated) {
      await sleep(Math.min(this.settings.settleMs, 250))
      return
    }
    await this.#waitForUrlChange(previousUrl, this.settings.navigationTimeoutMs)
    await sleep(this.settings.settleMs)
  }

  /**
   * Click an element: real mouse input in the top frame, injected DOM click in
   * cross-origin frames.
   * @param {{ ref?: string, selector?: string, frame?: number }} target element address.
   * @returns {Promise<{ clicked: Record<string, any>, meta: Record<string, any> | null }>} outcome.
   */
  async click(target) {
    const resolved = this.#resolveTarget(target)
    const before = await this.#meta()
    const beforeUrl = before !== null && typeof before.url === 'string' ? before.url : ''
    const startedAt = Date.now()
    if (resolved.frameId !== 0) {
      const result = await this.#execIn('click', { ref: resolved.ref, selector: resolved.selector }, resolved.frameId)
      if (result?.missing === true) throw new Error('该 iframe 中没有找到目标元素，请重新 snapshot')
      if (result?.error !== undefined) throw new Error(String(result.error))
      await this.#awaitPossibleNavigation(beforeUrl, startedAt)
      return { clicked: { tag: result?.tag ?? '', name: result?.name ?? '', frame: resolved.frameId }, meta: await this.#meta() }
    }
    const canUseCdp = !this.debuggerUnavailable && await this.#foreground()
    if (!canUseCdp) {
      const result = await this.#execIn('click', { ref: resolved.ref, selector: resolved.selector }, 0)
      if (result?.missing === true) throw new Error('没有找到目标元素，请重新 snapshot')
      if (result?.error !== undefined) throw new Error(String(result.error))
      await this.#awaitPossibleNavigation(beforeUrl, startedAt)
      return { clicked: { tag: result?.tag ?? '', name: result?.name ?? '' }, meta: await this.#meta() }
    }
    const located = await this.#execIn('locate', { ref: resolved.ref, selector: resolved.selector }, 0)
    if (located?.missing === true) {
      throw new Error(`没有找到目标元素（ref=${resolved.ref ?? ''} selector=${resolved.selector ?? ''}）。先调用 snapshot 获取 ref。`)
    }
    if (located?.error !== undefined) throw new Error(String(located.error))
    if (located?.disabled === true) throw new Error(`元素不可点击（disabled）: ${located.tag} "${located.name ?? ''}"`)
    if (located?.visible !== true) throw new Error(`元素不可见，无法点击: ${located.tag} "${located.name ?? ''}"`)
    if (located?.tag === 'select') throw new Error('目标是 select 下拉框；请用 action=type 并传入选项文本或 value')
    const x = Number(located.x)
    const y = Number(located.y)
    await this.#cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
    await this.#cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.#cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await this.#awaitPossibleNavigation(beforeUrl, startedAt)
    return { clicked: { tag: located.tag, name: located.name ?? '', type: located.type ?? '' }, meta: await this.#meta() }
  }

  /**
   * Enter text (or pick a select option / toggle a checkbox) in an element.
   * @param {{ ref?: string, selector?: string, frame?: number, text: string, clear: boolean, submit: boolean }} request typing request.
   * @returns {Promise<Record<string, any>>} typing outcome.
   */
  async type(request) {
    const resolved = this.#resolveTarget(request)
    const prepared = await this.#execIn('prepareType', {
      ref: resolved.ref,
      selector: resolved.selector,
      text: request.text,
      clear: request.clear,
    }, resolved.frameId)
    if (prepared?.missing === true) throw new Error('没有找到目标输入框。先调用 snapshot 获取 ref。')
    if (prepared?.error !== undefined) {
      const choices = Array.isArray(prepared.options) ? ` 可选值: ${prepared.options.join(' | ')}` : ''
      throw new Error(String(prepared.error) + choices)
    }
    if (prepared?.kind === 'select') {
      await sleep(Math.min(this.settings.settleMs, 250))
      return { typed: { kind: 'select', value: prepared.value, text: prepared.text }, meta: await this.#meta() }
    }
    if (prepared?.kind === 'toggle') {
      await sleep(Math.min(this.settings.settleMs, 250))
      return { typed: { kind: 'toggle', checked: prepared.checked, type: prepared.type }, meta: await this.#meta() }
    }
    let value = ''
    const canUseCdp = !this.debuggerUnavailable && await this.#foreground()
    if (resolved.frameId !== 0 || !canUseCdp) {
      if (request.text !== '') {
        const inserted = await this.#execIn('insertText', { text: request.text }, resolved.frameId)
        value = String(inserted?.value ?? '')
      }
    } else {
      if (request.text !== '') await this.#cdp('Input.insertText', { text: request.text })
      value = await this.#readFocusedValue()
      if (request.text !== '' && value === '') {
        const inserted = await this.#execIn('insertText', { text: request.text }, 0).catch(() => null)
        value = String(inserted?.value ?? '')
      }
    }
    if (request.submit === true) {
      const beforeSubmit = await this.#meta()
      const submitUrl = beforeSubmit !== null && typeof beforeSubmit.url === 'string' ? beforeSubmit.url : ''
      const submitAt = Date.now()
      await this.pressKey('Enter', { frame: resolved.frameId })
      await this.#awaitPossibleNavigation(submitUrl, submitAt)
    }
    await sleep(Math.min(this.settings.settleMs, 200))
    return {
      typed: { kind: 'text', value, tag: prepared?.tag ?? '', type: prepared?.type ?? '' },
      meta: await this.#meta(),
    }
  }

  /**
   * Read the focused control's value through CDP.
   * @returns {Promise<string>} current value.
   */
  async #readFocusedValue() {
    try {
      const result = await this.#cdp('Runtime.evaluate', {
        expression: "(() => { const el = document.activeElement; if (!el) return ''; if (el.isContentEditable) return String(el.innerText || ''); return el.value === undefined ? '' : String(el.value); })()",
        returnByValue: true,
      })
      return String(result?.result?.value ?? '')
    } catch {
      return ''
    }
  }

  /**
   * Press one key, in the top frame through CDP or in a frame through DOM events.
   * @param {string} key key name.
   * @param {{ frame?: number }} [options] target frame.
   * @returns {Promise<{ meta: Record<string, any> | null }>} page state.
   */
  async pressKey(key, options = {}) {
    const frameId = Number.isInteger(options.frame) && options.frame > 0 ? options.frame : 0
    const canUseCdp = frameId === 0 && !this.debuggerUnavailable && await this.#foreground()
    const before = await this.#meta()
    const beforeUrl = before !== null && typeof before.url === 'string' ? before.url : ''
    const startedAt = Date.now()
    if (!canUseCdp) {
      await this.#execIn('pressKey', { key }, frameId)
      if (key === 'Enter') await this.#awaitPossibleNavigation(beforeUrl, startedAt)
      await sleep(Math.min(this.settings.settleMs, 200))
      return { meta: await this.#meta() }
    }
    const description = KEY_MAP[key]
    if (description === undefined) {
      if (key.length > 0 && key.length <= 2) {
        await this.#cdp('Input.insertText', { text: key })
        return { meta: await this.#meta() }
      }
      throw new Error(`不支持的按键: ${key}。可用: ${Object.keys(KEY_MAP).join(', ')}`)
    }
    const base = {
      key: description.key,
      code: description.code,
      windowsVirtualKeyCode: description.windowsVirtualKeyCode,
      nativeVirtualKeyCode: description.windowsVirtualKeyCode,
    }
    await this.#cdp('Input.dispatchKeyEvent', {
      type: description.text === undefined ? 'rawKeyDown' : 'keyDown',
      ...base,
      ...(description.text === undefined ? {} : { text: description.text }),
    })
    await this.#cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
    if (key === 'Enter') await this.#awaitPossibleNavigation(beforeUrl, startedAt)
    await sleep(Math.min(this.settings.settleMs, 250))
    return { meta: await this.#meta() }
  }

  /**
   * Scroll the page (top frame through a synthetic gesture, frames through JS).
   * @param {{ direction?: string, amount?: number, frame?: number }} request scroll request.
   * @returns {Promise<Record<string, any>>} scroll outcome.
   */
  async scroll(request) {
    const direction = typeof request.direction === 'string' ? request.direction : 'down'
    const frameId = Number.isInteger(request.frame) && request.frame > 0 ? request.frame : 0
    if (frameId !== 0) {
      await this.#execIn('scroll', { direction, amount: request.amount }, frameId)
      await sleep(Math.min(this.settings.settleMs, 250))
      return { scroll: { direction, method: 'document' }, meta: await this.#meta() }
    }
    const meta = await this.#meta()
    const viewport = meta !== null && meta.viewport !== undefined ? meta.viewport : {}
    const viewportHeight = Number(viewport.height ?? 800)
    const viewportWidth = Number(viewport.width ?? 1200)
    if (direction === 'top' || direction === 'bottom') {
      const result = await this.#execIn('scroll', { direction }, 0)
      await sleep(Math.min(this.settings.settleMs, 250))
      return { scroll: { ...result, method: 'document' }, meta: await this.#meta() }
    }
    const amount = typeof request.amount === 'number' && request.amount > 0
      ? request.amount
      : Math.round(viewportHeight * 0.8)
    const deltaY = Math.round(amount) * (direction === 'up' ? -1 : 1)
    if (this.debuggerUnavailable || !(await this.#foreground())) {
      await this.#execIn('scroll', { direction, amount }, 0)
      await sleep(Math.min(this.settings.settleMs, 250))
      return { scroll: { deltaY, method: 'document' }, meta: await this.#meta() }
    }
    try {
      await this.#cdp('Input.synthesizeScrollGesture', {
        x: Math.round(viewportWidth / 2),
        y: Math.round(viewportHeight / 2),
        xDistance: 0,
        yDistance: -deltaY,
        speed: 800,
        gestureSourceType: 'mouse',
      }, 6000)
    } catch {
      await this.#execIn('scroll', { direction, amount }, 0)
    }
    await sleep(Math.min(this.settings.settleMs, 250))
    return { scroll: { deltaY, method: 'gesture' }, meta: await this.#meta() }
  }

  /**
   * Evaluate JavaScript: the top frame through CDP, other frames through the
   * extension's injected evaluator.
   * @param {string} expression JavaScript source.
   * @param {{ frame?: number }} [options] target frame.
   * @returns {Promise<{ value: any, isJson: boolean }>} result.
   */
  async evaluate(expression, options = {}) {
    if (typeof expression !== 'string' || expression.trim() === '') throw new Error('expression 不能为空')
    const frameId = Number.isInteger(options.frame) && options.frame > 0 ? options.frame : 0
    if (frameId !== 0) {
      const result = await this.#execIn('evaluate', { expression }, frameId, 40000)
      return { value: result?.value, isJson: result?.value !== undefined }
    }
    if (this.debuggerUnavailable) {
      const result = await this.#execIn('evaluate', { expression }, 0, 40000)
      return { value: result?.value, isJson: result?.value !== undefined }
    }
    const result = await this.#cdp('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      disableBreaks: true,
      timeout: 30000,
    }, 40000)
    if (result.exceptionDetails !== undefined && result.exceptionDetails !== null) {
      const details = result.exceptionDetails
      const text = details.exception !== undefined && details.exception !== null
        ? String(details.exception.description ?? details.exception.value ?? details.text ?? '')
        : String(details.text ?? '')
      const firstLine = text.split('\n').find((line) => line.trim() !== '') ?? 'unknown error'
      throw new Error(`页面脚本异常: ${firstLine.trim()}`)
    }
    const remote = result.result
    return { value: remote === null || typeof remote !== 'object' ? undefined : remote.value, isJson: true }
  }

  /**
   * Capture a screenshot of the controlled tab.
   * @param {{ fullPage?: boolean, directory?: string }} request capture options.
   * @returns {Promise<{ path: string, width: number, height: number, fullPage: boolean }>} saved file facts.
   */
  async screenshot(request) {
    const tabId = await this.#tab()
    await this.#foreground()
    await sleep(250)
    /** @type {Record<string, any>} */
    const params = { format: 'png', fromSurface: true }
    let width = 0
    let height = 0
    if (request.fullPage === true) {
      const metrics = await this.#cdp('Page.getLayoutMetrics')
      const content = metrics.cssContentSize ?? metrics.contentSize ?? {}
      width = Math.max(1, Math.ceil(Number(content.width ?? 0)))
      height = Math.max(1, Math.min(MAX_FULL_PAGE_HEIGHT, Math.ceil(Number(content.height ?? 0))))
      params.captureBeyondViewport = true
      params.clip = { x: 0, y: 0, width, height, scale: 1 }
    } else {
      const meta = await this.#meta()
      width = Number(meta?.viewport?.width ?? 0)
      height = Number(meta?.viewport?.height ?? 0)
    }
    let base64 = ''
    try {
      const captured = await this.#cdp('Page.captureScreenshot', params, 8000)
      base64 = String(captured.data ?? '')
    } catch {
      const captured = await this.#cdp('Page.captureScreenshot', { ...params, fromSurface: false }, 8000).catch(() => null)
      base64 = String(captured?.data ?? '')
    }
    if (base64 === '') {
      const fallback = await this.#call('tabs.screenshot', { tabId, format: 'png' }, 15000).catch(() => null)
      const dataUrl = String(fallback?.dataUrl ?? '')
      const marker = dataUrl.indexOf(',')
      if (marker > 0) base64 = dataUrl.slice(marker + 1)
    }
    if (base64 === '') {
      throw new Error('截图失败：当前标签页既无法通过调试器也无法通过扩展截图（可能窗口被最小化或页面受保护）')
    }
    const directory = typeof request.directory === 'string' && request.directory !== ''
      ? request.directory
      : this.#screenshotDirectory()
    mkdirSync(directory, { recursive: true })
    const path = join(directory, `browser-${timestamp()}.png`)
    writeFileSync(path, Buffer.from(base64, 'base64'))
    return { path, width, height, fullPage: request.fullPage === true }
  }

  /**
   * The directory screenshots are written to.
   * @returns {string} absolute directory.
   */
  #screenshotDirectory() {
    if (this.settings.screenshotDir !== '') return this.settings.screenshotDir
    const workspace = this.hooks.workspaceDirectory?.()
    if (typeof workspace === 'string' && workspace !== '') return join(workspace, 'browser-screenshots')
    return join(this.settings.extensionDir, '..', 'screenshots')
  }

  /**
   * Open a new tab and claim it.
   * @param {string} [url] initial URL.
   * @returns {Promise<{ meta: Record<string, any> | null, loadTimedOut: boolean }>} page state.
   */
  async newTab(url) {
    await this.ensure()
    const created = await this.#call('tabs.create', {
      url: typeof url === 'string' && url.trim() !== '' ? url : 'about:blank',
      active: true,
    })
    const tabId = created?.tab?.id
    if (!Number.isInteger(tabId)) throw new Error('无法在浏览器中创建标签页')
    await this.#claim(tabId)
    const ready = await this.#waitForReady(this.settings.navigationTimeoutMs)
    await sleep(this.settings.settleMs)
    return { meta: await this.#meta(), loadTimedOut: !ready }
  }

  /**
   * Switch control to one tab by 1-based index.
   * @param {number} index tab index.
   * @returns {Promise<Record<string, any>>} page state.
   */
  async switchTab(index) {
    const tabs = await this.tabs()
    const tab = tabs[index - 1]
    if (tab === undefined) throw new Error(`标签页序号 ${index} 不存在（共 ${tabs.length} 个）`)
    if (tab.id !== this.tabId) await this.#claim(tab.id)
    await sleep(Math.min(this.settings.settleMs, 250))
    return { meta: await this.#meta(), switched: true, tab }
  }

  /**
   * Close one tab by 1-based index.
   * @param {number} index tab index.
   * @returns {Promise<{ closed: Record<string, any>, remaining: number }>} close outcome.
   */
  async closeTab(index) {
    const tabs = await this.tabs()
    const tab = tabs[index - 1]
    if (tab === undefined) throw new Error(`标签页序号 ${index} 不存在（共 ${tabs.length} 个）`)
    await this.#call('tab.close', { tabId: tab.id }, 10000)
    this.#tabOrder = this.#tabOrder.filter((id) => id !== tab.id)
    if (tab.id === this.tabId) {
      this.tabId = null
      this.frameMap.clear()
    }
    const remaining = (await this.#listTabs()).length
    return { closed: tab, remaining }
  }

  /**
   * Wait for a delay, a text fragment, or a selector in any frame.
   * @param {{ ms?: number, text?: string, selector?: string, timeoutMs?: number }} request wait request.
   * @returns {Promise<Record<string, any>>} wait outcome.
   */
  async wait(request) {
    if (typeof request.ms === 'number' && request.ms > 0) {
      const ms = Math.min(30000, Math.floor(request.ms))
      await sleep(ms)
      return { waitedMs: ms, found: true }
    }
    const wantsText = typeof request.text === 'string' && request.text !== ''
    const wantsSelector = typeof request.selector === 'string' && request.selector !== ''
    if (!wantsText && !wantsSelector) throw new Error('wait 需要 ms、text 或 selector 之一')
    const timeoutMs = Math.min(60000, Math.max(0, Math.floor(Number(request.timeoutMs ?? 10000))))
    await this.#tab()
    const startedAt = Date.now()
    while (Date.now() - startedAt <= timeoutMs) {
      const probeArg = wantsText ? { text: request.text } : { selector: request.selector }
      const results = await this.#exec('probe', probeArg, { allFrames: true, returnAll: true, timeoutMs: 10000 }).catch(() => [])
      const found = results.some((entry) => entry?.ok === true && entry?.result?.found === true)
      if (found) return { found: true, waitedMs: Date.now() - startedAt }
      await sleep(250)
    }
    return { found: false, waitedMs: Date.now() - startedAt }
  }

  /**
   * Release control (never closes the user's browser).
   * @returns {Promise<{ released: boolean }>} release outcome.
   */
  async release() {
    if (this.tabId === null) return { released: false }
    const tabId = this.tabId
    try {
      await this.#call('tab.release', { tabId }, 8000)
    } catch {}
    this.tabId = null
    this.frameMap.clear()
    return { released: true }
  }

  /**
   * Alias for {@link release}: the `close` action must not quit the user's
   * browser in extension mode.
   * @returns {Promise<{ released: boolean }>} release outcome.
   */
  async closeBrowser() {
    return await this.release()
  }

  /**
   * Dispatch one forwarded CDP event from the extension.
   * @param {Record<string, any>} data event payload.
   */
  #onCdpEvent(data) {
    const method = data !== null && typeof data === 'object' ? data.method : undefined
    if (method !== 'Page.javascriptDialogOpening') return
    const tabId = data.tabId
    const params = data.params !== null && typeof data.params === 'object' ? data.params : {}
    this.lastDialog = {
      type: String(params.type ?? 'dialog'),
      message: String(params.message ?? ''),
      handledAt: Date.now(),
    }
    this.bridge.request('cdp.send', {
      tabId,
      method: 'Page.handleJavaScriptDialog',
      params: { accept: false },
    }, 5000).catch(() => {})
  }

  /** Release control and stop the bridge. */
  dispose() {
    this.disposed = true
    this.#stopHeartbeat()
    void this.release()
    void this.bridge.stop()
    this.frameMap.clear()
  }
}

/**
 * A filesystem-safe local timestamp.
 * @returns {string} `YYYYMMDD-HHmmss-SSS`.
 */
function timestamp() {
  const now = new Date()
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${date}-${time}-${pad(now.getMilliseconds(), 3)}`
}
