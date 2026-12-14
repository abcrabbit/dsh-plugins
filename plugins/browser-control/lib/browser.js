/**
 * One agent-facing browser session: launch or attach a Chromium, keep one CDP
 * connection, track the active tab, and expose the operations behind the
 * `browser` tool.
 *
 * State is intentionally lazy: constructing a session starts no process, and
 * the browser only launches when an action needs a page.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CdpConnection, CdpError, describeError } from './cdp.js'
import {
  listTabs,
  launchBrowser,
  probeDevtools,
  resolveBrowserExecutable,
  sleep,
  waitForDevtools,
} from './chrome.js'
import { callInPage, pageScripts } from './page-scripts.js'

/** Virtual key descriptions for the `press` action. */
export const KEY_MAP = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
}

/** Upper bound on a full-page screenshot height. */
const MAX_FULL_PAGE_HEIGHT = 16000

/** Timeout for ordinary page commands. */
const COMMAND_TIMEOUT_MS = 20000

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

/**
 * Resolve one plugin config object into effective settings.
 * @param {Record<string, unknown>} [config] raw Loader row config.
 * @param {string} defaultProfileDir DSH-owned browser profile directory.
 * @returns {Record<string, any>} resolved settings.
 */
export function resolveSettings(config, defaultProfileDir) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const port = Number.isInteger(raw.port) && raw.port > 0 && raw.port < 65536 ? raw.port : 9333
  const windowSize = typeof raw.windowSize === 'string' && /^\d+,\d+$/.test(raw.windowSize)
    ? raw.windowSize
    : '1440,960'
  return {
    port,
    executablePath: typeof raw.executablePath === 'string' ? raw.executablePath.trim() : '',
    profileDir: typeof raw.profileDir === 'string' && raw.profileDir.trim() !== ''
      ? raw.profileDir.trim()
      : defaultProfileDir,
    headless: raw.headless === true,
    launch: raw.launch !== false,
    windowSize,
    launchTimeoutMs: positiveInteger(raw.launchTimeoutMs, 25000),
    navigationTimeoutMs: positiveInteger(raw.navigationTimeoutMs, 30000),
    settleMs: positiveInteger(raw.settleMs, 350),
    maxSnapshotElements: positiveInteger(raw.maxSnapshotElements, 200),
    screenshotDir: typeof raw.screenshotDir === 'string' ? raw.screenshotDir.trim() : '',
  }
}

/** One controllable browser. */
export class BrowserSession {
  /**
   * @param {ReturnType<typeof resolveSettings>} settings resolved settings.
   * @param {{ workspaceDirectory?: () => string | undefined }} [hooks] host lookups.
   */
  constructor(settings, hooks = {}) {
    this.settings = settings
    this.hooks = hooks
    /** @type {CdpConnection | null} */
    this.connection = null
    /** @type {Record<string, any> | null} */
    this.info = null
    /** @type {string | null} */
    this.sessionId = null
    /** @type {string | null} */
    this.targetId = null
    /** @type {{ type: string, message: string, handledAt: number } | null} */
    this.lastDialog = null
    /** @type {string[]} stable tab id order so `index` does not drift between calls. */
    this.tabOrder = []
    /** @type {boolean} */
    this.disposed = false
  }

  /**
   * Probe the browser without launching it.
   * @returns {Promise<Record<string, any>>} reachability and connection state.
   */
  async status() {
    const version = await probeDevtools(this.settings.port)
    const connected = this.connection !== null && !this.connection.closed
    let tabs = []
    if (version !== null) {
      try {
        tabs = await listTabs(this.settings.port)
      } catch {
        tabs = []
      }
    }
    return {
      running: version !== null,
      connected,
      port: this.settings.port,
      profileDir: this.settings.profileDir,
      headless: this.settings.headless,
      browser: version !== null ? String(version.Browser ?? '') : '',
      protocol: version !== null ? String(version['Protocol-Version'] ?? '') : '',
      executable: this.info === null ? '' : String(this.info.executable ?? ''),
      launchedByPlugin: this.info === null ? false : this.info.launched === true,
      currentTabId: this.targetId,
      tabCount: tabs.length,
      tabs,
      lastDialog: this.lastDialog,
    }
  }

  /**
   * Ensure a browser endpoint and a CDP connection exist.
   * @param {{ launch?: boolean }} [options] whether launching is allowed.
   * @returns {Promise<Record<string, any>>} browser facts.
   */
  async ensure(options = {}) {
    if (this.disposed) throw new Error('浏览器控制插件已卸载')
    if (this.connection !== null && !this.connection.closed) {
      if (this.info === null) throw new Error('浏览器尚未连接')
      return this.info
    }
    const launchAllowed = options.launch !== false && this.settings.launch

    this.connection?.close()
    this.connection = null
    this.sessionId = null
    this.targetId = null

    let version = await probeDevtools(this.settings.port)
    let launched = false
    let executable = ''
    /** @type {number | undefined} */
    let pid
    if (version === null) {
      if (!launchAllowed) {
        throw new Error(
          `端口 ${this.settings.port} 上没有可控制的浏览器，且配置禁止自动启动。`
          + '请先手动启动 Chrome：chrome.exe --remote-debugging-port='
          + `${this.settings.port} --user-data-dir="<目录>"`,
        )
      }
      executable = resolveBrowserExecutable(this.settings.executablePath)
      const record = launchBrowser({
        executable,
        port: this.settings.port,
        profileDir: this.settings.profileDir,
        headless: this.settings.headless,
        windowSize: this.settings.windowSize,
      })
      pid = record.pid
      version = await waitForDevtools(this.settings.port, this.settings.launchTimeoutMs)
      launched = true
    }
    this.#assertChromium(version)
    const wsUrl = version.webSocketDebuggerUrl
    if (typeof wsUrl !== 'string' || wsUrl === '') {
      throw new Error('DevTools 端点没有返回 webSocketDebuggerUrl')
    }
    this.connection = await CdpConnection.open(wsUrl)
    this.connection.on('Page.javascriptDialogOpening', (params) => {
      const dialog = params !== null && typeof params === 'object' ? params : {}
      this.lastDialog = {
        type: String(dialog.type ?? 'dialog'),
        message: String(dialog.message ?? ''),
        handledAt: Date.now(),
      }
      const sessionId = this.sessionId
      if (sessionId === null) return
      this.connection?.send('Page.handleJavaScriptDialog', { accept: false }, sessionId, 5000).catch(() => {})
    })
    this.info = {
      browser: String(version.Browser ?? 'Chromium'),
      protocol: String(version['Protocol-Version'] ?? ''),
      port: this.settings.port,
      executable,
      pid,
      launched,
      profileDir: this.settings.profileDir,
    }
    return this.info
  }

  /**
   * Reject an endpoint that is not a Chromium browser.
   * @param {{ Browser?: string }} version DevTools version document.
   */
  #assertChromium(version) {
    const browser = String(version.Browser ?? '')
    if (!/^(Chrome|Chromium|HeadlessChrome|Edg)\//.test(browser) && !browser.toLowerCase().includes('chrome')) {
      throw new Error(
        `端口 ${this.settings.port} 上运行的不是 Chrome/Edge（${browser || '未知'}）。`
        + '请换一个 remote-debugging 端口，或关闭占用该端口的程序。',
      )
    }
  }

  /**
   * The live CDP connection.
   * @returns {CdpConnection} connection.
   */
  #connection() {
    if (this.connection === null || this.connection.closed) throw new Error('CDP 连接不可用')
    return this.connection
  }

  /**
   * Attach to one target with a flat session and enable the domains we use.
   * @param {string} targetId target to control.
   * @returns {Promise<string>} flat session id.
   */
  async #attach(targetId) {
    const connection = this.#connection()
    const result = await connection.send('Target.attachToTarget', { targetId, flatten: true })
    const sessionId = result.sessionId
    if (typeof sessionId !== 'string') throw new Error('Target.attachToTarget 没有返回 sessionId')
    this.sessionId = sessionId
    this.targetId = targetId
    await connection.send('Page.enable', {}, sessionId, COMMAND_TIMEOUT_MS).catch(() => {})
    await connection.send('Runtime.enable', {}, sessionId, COMMAND_TIMEOUT_MS).catch(() => {})
    // Keep the controlled tab in the foreground: the user can watch the work,
    // and compositor-driven input (scroll gestures) only reaches a visible tab.
    await connection.send('Page.bringToFront', {}, sessionId, 5000).catch(() => {})
    return sessionId
  }

  /**
   * Create a new page target.
   * @param {string} url initial URL.
   * @returns {Promise<string>} new target id.
   */
  async #createTarget(url) {
    const result = await this.#connection().send('Target.createTarget', { url })
    const targetId = result.targetId
    if (typeof targetId !== 'string') throw new Error('Target.createTarget 没有返回 targetId')
    return targetId
  }

  /**
   * Ensure the active tab exists and its flat session still answers.
   * @returns {Promise<string>} active session id.
   */
  async ensurePage() {
    await this.ensure()
    if (this.sessionId !== null && this.targetId !== null) {
      try {
        await this.#connection().send('Runtime.evaluate', { expression: '1' }, this.sessionId, 4000)
        return this.sessionId
      } catch {
        this.sessionId = null
        this.targetId = null
      }
    }
    const tabs = await listTabs(this.settings.port)
    const existing = tabs.find((tab) => tab.url !== 'about:blank') ?? tabs[0]
    const targetId = existing === undefined ? await this.#createTarget('about:blank') : existing.id
    return await this.#attach(targetId)
  }

  /**
   * Wait for one CDP event belonging to the active tab session.
   * @param {string} method event name.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether the event arrived.
   */
  #waitForEvent(method, timeoutMs) {
    const sessionId = this.sessionId
    if (sessionId === null) return Promise.resolve(false)
    const connection = this.#connection()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        unsubscribe()
        resolve(false)
      }, timeoutMs)
      const unsubscribe = connection.on(method, (_params, eventSessionId) => {
        if (eventSessionId !== sessionId) return
        clearTimeout(timer)
        unsubscribe()
        resolve(true)
      })
    })
  }

  /**
   * Wait until the page URL left `previousUrl` and the new document finished
   * loading.
   *
   * Back/forward restores and same-document navigations do not emit
   * `Page.loadEventFired`, so a load-event wait alone can block until its
   * timeout even though the page is already usable; this poll notices both.
   * @param {string} previousUrl URL before the navigation.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether a different, loaded URL was observed.
   */
  async #waitForUrlChange(previousUrl, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    let changed = false
    while (Date.now() < deadline) {
      await sleep(120)
      let state
      try {
        state = await this.#evaluateIn(pageScripts.pageMeta, {}, this.sessionId)
      } catch {
        continue
      }
      if (state === undefined || state === null) continue
      if (typeof state.url === 'string' && state.url !== previousUrl) changed = true
      if (changed && state.readyState === 'complete') return true
    }
    return false
  }

  /**
   * Wait for a navigation to settle, accepting either a load event or an
   * observed URL change with a complete document.
   * @param {string} previousUrl URL before the navigation.
   * @param {number} timeoutMs budget.
   * @returns {Promise<boolean>} whether the navigation was observed.
   */
  async #awaitNavigation(previousUrl, timeoutMs) {
    const loadEvent = this.#waitForEvent('Page.loadEventFired', timeoutMs)
    const urlChange = this.#waitForUrlChange(previousUrl, timeoutMs)
    const timeout = new Promise((resolve) => {
      setTimeout(() => resolve(false), timeoutMs)
    })
    return await Promise.race([loadEvent, urlChange, timeout])
  }

  /**
   * Evaluate one self-contained page function in a specific tab session.
   * @param {(...args: any[]) => any} fn page function.
   * @param {Record<string, unknown>} arg JSON argument.
   * @param {string} sessionId flat session id.
   * @returns {Promise<any>} returned value.
   */
  async #evaluateIn(fn, arg, sessionId) {
    const result = await this.#connection().send('Runtime.evaluate', {
      expression: callInPage(fn, arg),
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      disableBreaks: true,
    }, sessionId, COMMAND_TIMEOUT_MS)
    if (result.exceptionDetails !== undefined && result.exceptionDetails !== null) {
      throw new Error(`页面脚本执行失败: ${firstLineOf(result.exceptionDetails)}`)
    }
    const remote = result.result
    if (remote === null || typeof remote !== 'object') return undefined
    if (remote.type === 'undefined') return undefined
    return remote.value
  }

  /**
   * Run a page function in the active tab.
   * @param {(...args: any[]) => any} fn page function.
   * @param {Record<string, unknown>} [arg] JSON argument.
   * @returns {Promise<any>} returned value.
   */
  async evaluateInPage(fn, arg = {}) {
    const sessionId = await this.ensurePage()
    return await this.#evaluateIn(fn, arg, sessionId)
  }

  /**
   * Read page metadata through the active session.
   * @returns {Promise<Record<string, any>>} url, title, viewport, scroll, readyState.
   */
  async pageMeta() {
    return await this.evaluateInPage(pageScripts.pageMeta)
  }

  /**
   * Capture a snapshot of the active page.
   * @param {{ maxElements?: number, textChars?: number }} [options] bounds.
   * @returns {Promise<Record<string, any>>} snapshot payload.
   */
  async snapshot(options = {}) {
    return await this.evaluateInPage(pageScripts.snapshotPage, {
      maxElements: options.maxElements ?? this.settings.maxSnapshotElements,
      textChars: options.textChars ?? 0,
    })
  }

  /**
   * Navigate the active tab and wait for its load event.
   * @param {string} url target URL.
   * @returns {Promise<{ meta: Record<string, any>, loadTimedOut: boolean }>} page state.
   */
  async open(url) {
    if (typeof url !== 'string' || url.trim() === '') throw new Error('url 不能为空')
    if (/^javascript:/i.test(url.trim())) throw new Error('不接受 javascript: URL，请使用 eval 动作')
    const sessionId = await this.ensurePage()
    const before = await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId)
    const previousUrl = before !== null && typeof before === 'object' && typeof before.url === 'string' ? before.url : ''
    const navigation = this.#awaitNavigation(previousUrl, this.settings.navigationTimeoutMs)
    const result = await this.#connection().send('Page.navigate', { url }, sessionId, COMMAND_TIMEOUT_MS)
    if (result.errorText !== undefined && String(result.errorText) !== '') {
      throw new Error(`导航失败: ${String(result.errorText)}`)
    }
    const didLoad = await navigation
    await sleep(this.settings.settleMs)
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId), loadTimedOut: !didLoad }
  }

  /**
   * Reload the active tab.
   * @returns {Promise<{ meta: Record<string, any>, loadTimedOut: boolean }>} page state.
   */
  async reload() {
    const sessionId = await this.ensurePage()
    const loaded = this.#waitForEvent('Page.loadEventFired', this.settings.navigationTimeoutMs)
    await this.#connection().send('Page.reload', { ignoreCache: true }, sessionId, COMMAND_TIMEOUT_MS)
    const didLoad = await loaded
    await sleep(this.settings.settleMs)
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId), loadTimedOut: !didLoad }
  }

  /**
   * Move in the tab's history.
   * @param {'back' | 'forward'} direction history direction.
   * @returns {Promise<{ meta: Record<string, any>, moved: boolean }>} page state.
   */
  async history(direction) {
    const sessionId = await this.ensurePage()
    const connection = this.#connection()
    const before = await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId)
    const previousUrl = before !== null && typeof before === 'object' && typeof before.url === 'string' ? before.url : ''
    const history = await connection.send('Page.getNavigationHistory', {}, sessionId)
    const entries = Array.isArray(history.entries) ? history.entries : []
    const index = Number(history.currentIndex)
    const target = direction === 'back' ? entries[index - 1] : entries[index + 1]
    if (target === undefined) {
      throw new Error(direction === 'back' ? '没有可后退的历史记录' : '没有可前进的历史记录')
    }
    await connection.send('Page.navigateToHistoryEntry', { entryId: target.id }, sessionId, COMMAND_TIMEOUT_MS)
    // Back/forward often restores from cache without a load event; poll the URL.
    const moved = await this.#waitForUrlChange(previousUrl, Math.min(this.settings.navigationTimeoutMs, 10000))
    await sleep(this.settings.settleMs)
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId), moved }
  }

  /**
   * Click one element by snapshot ref or CSS selector, using real mouse input.
   * @param {{ ref?: string, selector?: string }} target element address.
   * @returns {Promise<{ clicked: Record<string, any>, meta: Record<string, any> }>} outcome.
   */
  async click(target) {
    const sessionId = await this.ensurePage()
    const located = await this.#evaluateIn(pageScripts.locateElement, target, sessionId)
    if (located === null || typeof located !== 'object') throw new Error('无法定位元素')
    if (located.error !== undefined) throw new Error(String(located.error))
    if (located.missing === true) {
      throw new Error(`没有找到目标元素（ref=${target.ref ?? ''} selector=${target.selector ?? ''}）。先调用 snapshot 获取 ref。`)
    }
    if (located.disabled === true) throw new Error(`元素不可点击（disabled）: ${located.tag} "${located.name ?? ''}"`)
    if (located.visible !== true) throw new Error(`元素不可见，无法点击: ${located.tag} "${located.name ?? ''}"`)
    if (located.tag === 'select') throw new Error('目标是 select 下拉框；请用 action=type 并传入选项文本或 value')
    const connection = this.#connection()
    const x = located.x
    const y = located.y
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, sessionId)
    await connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId)
    await connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId)
    await sleep(this.settings.settleMs)
    return {
      clicked: { tag: located.tag, name: located.name ?? '', type: located.type ?? '' },
      meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId),
    }
  }

  /**
   * Focus one element, optionally clear it, then insert text.
   * @param {{ ref?: string, selector?: string, text: string, clear: boolean, submit: boolean }} request typing request.
   * @returns {Promise<Record<string, any>>} typing outcome and page state.
   */
  async type(request) {
    const sessionId = await this.ensurePage()
    const prepared = await this.#evaluateIn(pageScripts.prepareTyping, {
      ref: request.ref,
      selector: request.selector,
      text: request.text,
      clear: request.clear,
    }, sessionId)
    if (prepared === null || typeof prepared !== 'object') throw new Error('无法定位元素')
    if (prepared.missing === true) throw new Error('没有找到目标输入框。先调用 snapshot 获取 ref。')
    if (prepared.error !== undefined) {
      const choices = Array.isArray(prepared.options) ? ` 可选值: ${prepared.options.join(' | ')}` : ''
      throw new Error(String(prepared.error) + choices)
    }
    if (prepared.tag === 'select') {
      await sleep(Math.min(this.settings.settleMs, 200))
      return {
        typed: { kind: 'select', value: prepared.value, text: prepared.text },
        meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId),
      }
    }
    if (prepared.kind === 'toggle') {
      await sleep(Math.min(this.settings.settleMs, 200))
      return {
        typed: { kind: 'toggle', checked: prepared.checked, type: prepared.type },
        meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId),
      }
    }
    if (request.text !== '') {
      await this.#connection().send('Input.insertText', { text: request.text }, sessionId, COMMAND_TIMEOUT_MS)
      await sleep(Math.min(this.settings.settleMs, 200))
    }
    let readBack = await this.#evaluateIn(pageScripts.readBackValue, {}, sessionId)
    if (request.text !== '' && (readBack === null || readBack.value === '')) {
      const fallback = await this.#evaluateIn(forceValue, { text: request.text, clear: request.clear }, sessionId)
      if (fallback !== null && typeof fallback === 'object') readBack = fallback
    }
    if (request.submit === true) await this.pressKey('Enter')
    return {
      typed: {
        kind: 'text',
        value: readBack === null ? '' : readBack.value,
        tag: prepared.tag,
        type: prepared.type ?? '',
      },
      meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId),
    }
  }

  /**
   * Press one keyboard key in the active tab.
   * @param {string} key key name from {@link KEY_MAP}, or one short character.
   * @returns {Promise<{ meta: Record<string, any> }>} page state.
   */
  async pressKey(key) {
    const sessionId = await this.ensurePage()
    const connection = this.#connection()
    const description = KEY_MAP[key]
    if (description === undefined) {
      if (key.length > 0 && key.length <= 2) {
        await connection.send('Input.insertText', { text: key }, sessionId, COMMAND_TIMEOUT_MS)
        return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId) }
      }
      throw new Error(`不支持的按键: ${key}。可用: ${Object.keys(KEY_MAP).join(', ')}`)
    }
    const base = {
      key: description.key,
      code: description.code,
      windowsVirtualKeyCode: description.windowsVirtualKeyCode,
      nativeVirtualKeyCode: description.windowsVirtualKeyCode,
    }
    await connection.send('Input.dispatchKeyEvent', {
      type: description.text === undefined ? 'rawKeyDown' : 'keyDown',
      ...base,
      ...(description.text === undefined ? {} : { text: description.text }),
    }, sessionId, COMMAND_TIMEOUT_MS)
    await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId, COMMAND_TIMEOUT_MS)
    await sleep(Math.min(this.settings.settleMs, 250))
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId) }
  }

  /**
   * Scroll the active page.
   *
   * A synthetic scroll gesture is used instead of a raw wheel event: Chromium
   * drops (and sometimes never answers) mouse-wheel input for a tab that is not
   * the foreground tab, while a gesture is delivered to the page reliably. A
   * scripted document scroll is the last fallback.
   * @param {{ direction?: string, amount?: number }} request scroll request.
   * @returns {Promise<Record<string, any>>} resulting scroll state.
   */
  async scroll(request) {
    const sessionId = await this.ensurePage()
    const direction = typeof request.direction === 'string' ? request.direction : 'down'
    if (direction === 'top' || direction === 'bottom') {
      const result = await this.#evaluateIn(pageScripts.scrollToEdge, { edge: direction }, sessionId)
      await sleep(Math.min(this.settings.settleMs, 250))
      return { scroll: { ...result, method: 'document' }, meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId) }
    }
    const meta = await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId)
    const viewport = meta !== null && typeof meta === 'object' && meta.viewport !== undefined ? meta.viewport : {}
    const viewportHeight = Number(viewport.height ?? 800)
    const viewportWidth = Number(viewport.width ?? 1200)
    const amount = typeof request.amount === 'number' && request.amount > 0
      ? request.amount
      : Math.round(viewportHeight * 0.8)
    const deltaY = Math.round(amount) * (direction === 'up' ? -1 : 1)
    let method = 'gesture'
    try {
      await this.#connection().send('Input.synthesizeScrollGesture', {
        x: Math.round(viewportWidth / 2),
        y: Math.round(viewportHeight / 2),
        xDistance: 0,
        yDistance: -deltaY,
        speed: 800,
        gestureSourceType: 'mouse',
      }, sessionId, 6000)
    } catch {
      method = 'document'
      await this.#evaluateIn(function (arg) {
        window.scrollBy(0, arg.deltaY)
        return { y: Math.round(window.scrollY) }
      }, { deltaY }, sessionId)
    }
    await sleep(Math.min(this.settings.settleMs, 250))
    const after = await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId)
    return { scroll: { deltaY, method }, meta: after }
  }

  /**
   * Evaluate arbitrary JavaScript in the active page.
   * @param {string} expression JavaScript source.
   * @returns {Promise<{ value: any, isJson: boolean }>} the result.
   */
  async evaluate(expression) {
    if (typeof expression !== 'string' || expression.trim() === '') throw new Error('expression 不能为空')
    const sessionId = await this.ensurePage()
    const result = await this.#connection().send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
      disableBreaks: true,
      timeout: 30000,
    }, sessionId, 40000)
    if (result.exceptionDetails !== undefined && result.exceptionDetails !== null) {
      throw new Error(`页面脚本异常: ${firstLineOf(result.exceptionDetails)}`)
    }
    const remote = result.result
    const value = remote === null || typeof remote !== 'object' ? undefined : remote.value
    return { value, isJson: remote !== null && typeof remote === 'object' && remote.type !== 'undefined' }
  }

  /**
   * Bring the controlled tab to the foreground and wait until the document
   * reports itself visible.
   *
   * Chromium reports `hidden` for an occluded window and withholds screenshot
   * frames for it, which stalls `Page.captureScreenshot`. Raising the tab makes
   * both the user-visible mode and capture work.
   * @param {string} sessionId active tab session.
   */
  async #ensureForeground(sessionId) {
    const connection = this.#connection()
    await connection.send('Page.bringToFront', {}, sessionId, 5000).catch(() => {})
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try {
        const state = await this.#evaluateIn(function () {
          return { visibility: document.visibilityState }
        }, {}, sessionId)
        if (state !== null && typeof state === 'object' && state.visibility === 'visible') return
      } catch {}
      await sleep(150)
    }
  }

  /**
   * Capture a PNG screenshot of the active page.
   * @param {{ fullPage?: boolean, directory?: string }} request capture options.
   * @returns {Promise<{ path: string, width: number, height: number, fullPage: boolean }>} saved file facts.
   */
  async screenshot(request) {
    const sessionId = await this.ensurePage()
    const connection = this.#connection()
    await this.#ensureForeground(sessionId)
    /** @type {Record<string, any>} */
    const params = { format: 'png', fromSurface: true }
    let width = 0
    let height = 0
    if (request.fullPage === true) {
      const metrics = await connection.send('Page.getLayoutMetrics', {}, sessionId)
      const content = metrics.cssContentSize ?? metrics.contentSize ?? {}
      const contentWidth = Math.max(1, Math.ceil(Number(content.width ?? 0)))
      const contentHeight = Math.max(1, Math.min(MAX_FULL_PAGE_HEIGHT, Math.ceil(Number(content.height ?? 0))))
      width = contentWidth
      height = contentHeight
      params.captureBeyondViewport = true
      params.clip = { x: 0, y: 0, width: contentWidth, height: contentHeight, scale: 1 }
    } else {
      const meta = await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId)
      width = Number(meta?.viewport?.width ?? 0)
      height = Number(meta?.viewport?.height ?? 0)
    }
    let captured
    try {
      captured = await connection.send('Page.captureScreenshot', params, sessionId, 8000)
    } catch {
      // No surface frame yet (window still not composited): capture from the
      // renderer instead.
      const fallback = { ...params, fromSurface: false }
      captured = await connection.send('Page.captureScreenshot', fallback, sessionId, 8000)
    }
    const data = captured.data
    if (typeof data !== 'string' || data === '') throw new Error('截图失败：DevTools 没有返回图像数据')
    const directory = typeof request.directory === 'string' && request.directory !== ''
      ? request.directory
      : this.#screenshotDirectory()
    mkdirSync(directory, { recursive: true })
    const filePath = join(directory, `browser-${timestamp()}.png`)
    writeFileSync(filePath, Buffer.from(data, 'base64'))
    return { path: filePath, width, height, fullPage: request.fullPage === true }
  }

  /**
   * The directory screenshots are written to.
   * @returns {string} absolute directory.
   */
  #screenshotDirectory() {
    if (this.settings.screenshotDir !== '') return this.settings.screenshotDir
    const workspace = this.hooks.workspaceDirectory?.()
    if (typeof workspace === 'string' && workspace !== '') return join(workspace, 'browser-screenshots')
    return join(this.settings.profileDir, '..', 'screenshots')
  }

  /**
   * List controllable tabs in a session-stable order.
   *
   * The DevTools `/json/list` order is not guaranteed stable across calls, so an
   * index taken from one listing could address another tab in the next call.
   * Tab ids seen first keep their position; new tabs are appended and closed tabs
   * are dropped.
   * @returns {Promise<Array<Record<string, any>>>} tabs with 1-based index and active flag.
   */
  async tabs() {
    await this.ensure()
    const raw = await listTabs(this.settings.port)
    const byId = new Map(raw.map((tab) => [tab.id, tab]))
    const order = this.tabOrder.filter((id) => byId.has(id))
    for (const tab of raw) {
      if (!order.includes(tab.id)) order.push(tab.id)
    }
    this.tabOrder = order
    return order.map((id, index) => {
      const tab = byId.get(id)
      return { index: index + 1, id: tab.id, title: tab.title, url: tab.url, active: tab.id === this.targetId }
    })
  }

  /**
   * Open a new tab and make it active.
   * @param {string} [url] initial URL.
   * @returns {Promise<Record<string, any>>} page state of the new tab.
   */
  async newTab(url) {
    await this.ensure()
    const targetId = await this.#createTarget('about:blank')
    const sessionId = await this.#attach(targetId)
    if (typeof url === 'string' && url.trim() !== '') return await this.open(url)
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId), loadTimedOut: false }
  }

  /**
   * Switch to one tab by 1-based index.
   * @param {number} index tab index from {@link tabs}.
   * @returns {Promise<Record<string, any>>} page state of the tab.
   */
  async switchTab(index) {
    const tabs = await this.tabs()
    const tab = tabs[index - 1]
    if (tab === undefined) throw new Error(`标签页序号 ${index} 不存在（共 ${tabs.length} 个）`)
    if (tab.id === this.targetId) {
      return { meta: await this.evaluateInPage(pageScripts.pageMeta), switched: false, tab }
    }
    const sessionId = await this.#attach(tab.id)
    await sleep(Math.min(this.settings.settleMs, 250))
    return { meta: await this.#evaluateIn(pageScripts.pageMeta, {}, sessionId), switched: true, tab }
  }

  /**
   * Close one tab by 1-based index.
   * @param {number} index tab index from {@link tabs}.
   * @returns {Promise<{ closed: Record<string, any>, remaining: number }>} close outcome.
   */
  async closeTab(index) {
    const tabs = await this.tabs()
    const tab = tabs[index - 1]
    if (tab === undefined) throw new Error(`标签页序号 ${index} 不存在（共 ${tabs.length} 个）`)
    await this.#connection().send('Target.closeTarget', { targetId: tab.id })
    this.tabOrder = this.tabOrder.filter((id) => id !== tab.id)
    if (tab.id === this.targetId) {
      this.sessionId = null
      this.targetId = null
    }
    const remaining = (await listTabs(this.settings.port)).length
    return { closed: tab, remaining }
  }

  /**
   * Wait for a delay, a text fragment, or a selector.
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
    const sessionId = await this.ensurePage()
    const startedAt = Date.now()
    while (Date.now() - startedAt <= timeoutMs) {
      if (wantsText) {
        const result = await this.#evaluateIn(pageScripts.pageHasText, { text: request.text }, sessionId)
        if (result !== null && result.found === true) return { found: true, waitedMs: Date.now() - startedAt }
      }
      if (wantsSelector) {
        const result = await this.#evaluateIn(pageScripts.pageHasSelector, { selector: request.selector }, sessionId)
        if (result !== null && result.found === true) return { found: true, waitedMs: Date.now() - startedAt }
      }
      await sleep(250)
    }
    return { found: false, waitedMs: Date.now() - startedAt }
  }

  /**
   * Close the controlled browser.
   * @returns {Promise<{ closed: boolean }>} outcome.
   */
  async closeBrowser() {
    let connection = this.connection !== null && !this.connection.closed ? this.connection : null
    if (connection === null) {
      const version = await probeDevtools(this.settings.port)
      const wsUrl = version === null ? '' : String(version.webSocketDebuggerUrl ?? '')
      if (wsUrl !== '') {
        try {
          connection = await CdpConnection.open(wsUrl, 5000)
        } catch {
          connection = null
        }
      }
    }
    let closed = false
    if (connection !== null) {
      try {
        await connection.send('Browser.close', {}, undefined, 5000)
        closed = true
      } catch {
        closed = false
      }
      connection.close()
    }
    this.connection?.close()
    this.connection = null
    this.info = null
    this.sessionId = null
    this.targetId = null
    return { closed }
  }

  /** Release plugin-owned resources; the browser window itself is left running. */
  dispose() {
    this.disposed = true
    this.connection?.close()
    this.connection = null
    this.info = null
    this.sessionId = null
    this.targetId = null
  }
}

/**
 * Read one value through the focused control after `Input.insertText` did not
 * change it. Some editors only accept a native value setter plus input events.
 * @param {{ text: string, clear: boolean }} arg insertion request.
 * @returns {{ value: string }} resulting value.
 */
function forceValue(arg) {
  const el = document.activeElement
  if (el === null) return { value: '' }
  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea') return { value: '' }
  const prototype = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value')
  const existing = arg.clear === true ? '' : String(el.value === null || el.value === undefined ? '' : el.value)
  const next = existing + arg.text
  if (descriptor !== undefined && typeof descriptor.set === 'function') descriptor.set.call(el, next)
  else el.value = next
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return { value: next }
}

/**
 * The first meaningful line of a CDP exception description.
 * @param {any} exceptionDetails CDP exception payload.
 * @returns {string} one-line detail.
 */
function firstLineOf(exceptionDetails) {
  const details = exceptionDetails
  const text = details.exception !== undefined && details.exception !== null
    ? String(details.exception.description ?? details.exception.value ?? details.text ?? '')
    : String(details.text ?? '')
  const line = text.split('\n').find((entry) => entry.trim() !== '') ?? ''
  return line.trim() === '' ? 'unknown error' : line.trim()
}

/**
 * A filesystem-safe local timestamp.
 * @returns {string} `YYYYMMDD-HHmmss-SSS`.
 */
function timestamp() {
  const now = new Date()
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
  ].join('') + '-' + [
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('') + '-' + pad(now.getMilliseconds(), 3)
}

export { describeError, CdpError }
