/**
 * DSH Browser Control service worker.
 *
 * Owns the single WebSocket bridge connection to the DSH Host plugin, executes
 * bridge requests through chrome.tabs / chrome.scripting / chrome.debugger, and
 * forwards tab and CDP dialog events back to the Host. Every request is answered
 * exactly once (`{id, ok, result}` or `{id, ok: false, error, code}`); events use
 * the same socket without an id.
 */
import { OPS } from './ops.js'

/** Packaged fallback that the Host rewrites with the real bridge URL at setup. */
const BRIDGE_CONFIG_PATH = 'bridge-config.json'
/** Alarm name reused for the keepalive and as the reconnect safety net. */
const KEEPALIVE_ALARM = 'dsh-bc-keepalive'
/** Chrome's minimum alarm period; also a wake-up at least every 30 seconds. */
const KEEPALIVE_PERIOD_MINUTES = 0.5
/** Reconnect backoff bounds. */
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15000
/** Debugger protocol version used for chrome.debugger.attach. */
const DEBUGGER_PROTOCOL = '1.3'
/** How long the options-page "test" button waits for the socket to open. */
const CONNECTION_PROBE_TIMEOUT_MS = 4000
/** Subprotocol that carries the bridge token outside the WebSocket URL. */
const BRIDGE_SUBPROTOCOL = 'dsh-bridge.v1'
/**
 * The Host refreshes bridge-config.json every 15s while the bridge is up. Only
 * attempt a WebSocket while the heartbeat is fresh, so a closed/restarting DSH
 * never leaves net::ERR_CONNECTION_REFUSED entries in chrome://extensions.
 */
const BRIDGE_HEARTBEAT_STALE_MS = 90000
/** While the bridge is offline, re-read the local config at this cadence (no network). */
const BRIDGE_OFFLINE_RECHECK_MS = 3000
/** chrome.storage.local keys. */
const STORAGE_BRIDGE_URL = 'bridgeUrl'
const STORAGE_CONTROLLED_TAB = 'controlledTabId'
/** URL prefixes hidden from tabs.list, with about:blank kept visible. */
const BLOCKED_TAB_URL_PREFIXES = ['chrome://', 'chrome-extension://', 'edge://', 'about:', 'chrome-error://', 'devtools://', 'view-source:', 'chrome-search://']
const WEBSTORE_URL_MARKER = 'chrome.google.com/webstore'
/** Badge labels and colors per connection state. */
const BADGE_TEXT = { ON: 'ON', OFF: 'OFF', ERR: 'ERR', SET: 'SET' }
const BADGE_COLOR = { ON: '#16A34A', OFF: '#6B7280', ERR: '#DC2626', SET: '#D97706' }

/** The live WebSocket, or null when disconnected. */
let socket = null
/** True while the current socket is open. */
let connected = false
/** Resolved bridge URL, or '' before pairing. */
let bridgeUrl = ''
/** True when bridge-config.json reports a live, fresh Host bridge. */
let bridgeReady = false
/** Consecutive failed connection attempts, used for exponential backoff. */
let reconnectAttempt = 0
/** Pending reconnect timer, or null. */
let reconnectTimer = null
/** Pending local config re-check timer, or null. */
let configRecheckTimer = null
/** Guard against overlapping async connect() probes. */
let connectPending = false
/** True when the last socket failed before closing (badge shows ERR). */
let socketErrored = false
/** Id of the tab the Host claimed through tab.claim, or null. */
let controlledTabId = null
/** Tabs this service worker believes it has attached the debugger to. */
const attachedTabs = new Set()
/** One-shot bootstrap promise so onStartup/onInstalled/top-level share work. */
let bootstrapPromise = null

/**
 * Resolve the bridge URL and whether the Host bridge is currently alive.
 * The packaged bridge-config.json is refreshed by the Host with `online` and
 * `heartbeatAt`; a stale/offline config means DSH is closed, so we only poll
 * that local file instead of producing a failed WebSocket connection.
 * @returns {Promise<{ url: string, ready: boolean }>} bridge state.
 */
async function resolveBridgeState() {
  let config = null
  try {
    const response = await fetch(chrome.runtime.getURL(BRIDGE_CONFIG_PATH), { cache: 'no-store' })
    if (response.ok) {
      const parsed = await response.json()
      if (parsed !== null && typeof parsed === 'object') config = parsed
    }
  } catch (error) {}
  let storedUrl = ''
  try {
    const stored = await chrome.storage.local.get(STORAGE_BRIDGE_URL)
    const value = stored !== null && typeof stored === 'object' ? stored[STORAGE_BRIDGE_URL] : ''
    if (typeof value === 'string' && value.trim() !== '') storedUrl = value.trim()
  } catch (error) {}
  const configUrl = config !== null && typeof config.url === 'string' ? config.url.trim() : ''
  const url = storedUrl !== '' ? storedUrl : configUrl
  if (url === '') return { url: '', ready: false }
  if (config === null) {
    // A manually saved URL with no packaged config: keep the old behaviour.
    return { url: url, ready: storedUrl !== '' }
  }
  if (config.online === false) return { url: url, ready: false }
  if (typeof config.heartbeatAt === 'number') {
    return { url: url, ready: Date.now() - config.heartbeatAt <= BRIDGE_HEARTBEAT_STALE_MS }
  }
  // Older Host builds wrote only { url }: accept it for backward compatibility.
  return { url: url, ready: true }
}

/**
 * Resolve the bridge URL only.
 * @returns {Promise<string>} bridge URL, or '' when unpaired.
 */
async function resolveBridgeUrl() {
  return (await resolveBridgeState()).url
}

/**
 * Start the bridge once per service-worker lifetime.
 * @returns {Promise<void>} resolves when the URL is known and connect() ran.
 */
function bootstrap() {
  if (bootstrapPromise === null) bootstrapPromise = bootstrapInternal()
  return bootstrapPromise
}

/** @returns {Promise<void>} shared bootstrap implementation (never rejects). */
async function bootstrapInternal() {
  try {
    await restoreControlledTab()
  } catch (error) {}
  try {
    await ensureKeepaliveAlarm()
  } catch (error) {}
  try {
    const state = await resolveBridgeState()
    bridgeUrl = state.url
    bridgeReady = state.ready
  } catch (error) {
    bridgeUrl = ''
    bridgeReady = false
  }
  try {
    if (bridgeUrl === '') {
      await setBadge('SET')
      return
    }
    if (bridgeReady !== true) {
      await setBadge('OFF')
      scheduleConfigCheck()
      return
    }
    reconnectAttempt = 0
    void connect()
  } catch (error) {
    try {
      await setBadge('ERR')
    } catch (error2) {}
  }
}

/** Restore the controlled tab id across service-worker restarts, dropping stale ids. */
async function restoreControlledTab() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_CONTROLLED_TAB)
    const tabId = stored !== null && typeof stored === 'object' ? stored[STORAGE_CONTROLLED_TAB] : null
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) return
    try {
      await chrome.tabs.get(tabId)
      controlledTabId = tabId
    } catch (error) {
      controlledTabId = null
    }
  } catch (error) {}
}

/** Persist the current controlledTabId (or clear it). */
async function persistControlledTab() {
  try {
    if (controlledTabId === null) await chrome.storage.local.remove(STORAGE_CONTROLLED_TAB)
    else await chrome.storage.local.set({ [STORAGE_CONTROLLED_TAB]: controlledTabId })
  } catch (error) {}
}

/** Create the keepalive alarm if it does not exist yet. */
async function ensureKeepaliveAlarm() {
  try {
    const existing = await chrome.alarms.get(KEEPALIVE_ALARM)
    if (existing === undefined) chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: KEEPALIVE_PERIOD_MINUTES })
  } catch (error) {
    try {
      chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: KEEPALIVE_PERIOD_MINUTES })
    } catch (error2) {}
  }
}

/**
 * Update the extension badge.
 * @param {'ON' | 'OFF' | 'ERR' | 'SET'} state connection state.
 * @returns {Promise<void>} resolves after both badge calls settle.
 */
async function setBadge(state) {
  const text = BADGE_TEXT[state] !== undefined ? BADGE_TEXT[state] : BADGE_TEXT.SET
  const color = BADGE_COLOR[state] !== undefined ? BADGE_COLOR[state] : BADGE_COLOR.SET
  try {
    await chrome.action.setBadgeBackgroundColor({ color: color })
  } catch (error) {}
  try {
    await chrome.action.setBadgeText({ text: text })
  } catch (error) {}
}

/**
 * Open the bridge WebSocket if the Host heartbeat is fresh. When DSH is closed
 * or restarting this reads the local config, keeps badge OFF, and retries the
 * local read — never a failing network connection.
 * @returns {Promise<void>} resolves once the attempt is scheduled or started.
 */
async function connect() {
  if (socket !== null && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return
  if (connectPending) return
  connectPending = true
  try {
    let state
    try {
      state = await resolveBridgeState()
    } catch (error) {
      state = { url: '', ready: false }
    }
    bridgeUrl = state.url
    bridgeReady = state.ready
    if (bridgeUrl === '') {
      await setBadge('SET')
      scheduleConfigCheck()
      return
    }
    if (bridgeReady !== true) {
      await setBadge('OFF')
      scheduleConfigCheck()
      return
    }
    clearConfigCheck()
    if (socket !== null && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return
    clearReconnectTimer()
    socketErrored = false
    let endpoint
    try {
      endpoint = new URL(bridgeUrl)
    } catch (error) {
      socketErrored = true
      await setBadge('ERR')
      scheduleReconnect()
      return
    }
    const token = endpoint.searchParams.get('token') ?? ''
    endpoint.searchParams.delete('token')
    const protocols = token !== '' ? [BRIDGE_SUBPROTOCOL, token] : undefined
    let ws
    try {
      ws = protocols === undefined
        ? new WebSocket(endpoint.toString())
        : new WebSocket(endpoint.toString(), protocols)
    } catch (error) {
      socketErrored = true
      await setBadge('ERR')
      scheduleReconnect()
      return
    }
    socket = ws
    ws.addEventListener('open', function () { void handleOpen(ws) })
    ws.addEventListener('message', function (event) {
      if (socket !== ws) return
      if (typeof event.data === 'string') handleFrame(event.data)
    })
    ws.addEventListener('close', function () { handleClose(ws) })
    ws.addEventListener('error', function () {
      if (socket !== ws) return
      socketErrored = true
      void setBadge('ERR')
      scheduleReconnect()
    })
  } finally {
    connectPending = false
  }
}

/**
 * Announce the extension once the socket is open.
 * @param {WebSocket} ws socket that opened.
 * @returns {Promise<void>} resolves after hello and badge updates.
 */
async function handleOpen(ws) {
  if (socket !== ws) return
  connected = true
  reconnectAttempt = 0
  clearReconnectTimer()
  clearConfigCheck()
  await setBadge('ON')
  sendEvent('hello', {
    extensionVersion: chrome.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
  })
}

/**
 * Handle a socket closure and schedule the next attempt.
 * @param {WebSocket} ws socket that closed.
 */
function handleClose(ws) {
  if (socket !== ws) return
  socket = null
  connected = false
  void setBadge(socketErrored ? 'ERR' : 'OFF')
  scheduleReconnect()
}

/** Schedule a reconnect with exponential backoff from 1s up to 15s. */
function scheduleReconnect() {
  if (bridgeUrl === '') return
  if (reconnectTimer !== null) return
  const exponent = Math.min(Math.max(reconnectAttempt, 0), 4)
  const delay = Math.min(RECONNECT_BASE_MS * Math.pow(2, exponent), RECONNECT_MAX_MS)
  reconnectAttempt = Math.min(reconnectAttempt + 1, 10)
  reconnectTimer = setTimeout(function () {
    reconnectTimer = null
    void connect()
  }, delay)
}

/** Cancel any pending reconnect timer. */
function clearReconnectTimer() {
  if (reconnectTimer === null) return
  clearTimeout(reconnectTimer)
  reconnectTimer = null
}

/** Poll the local config while the Host bridge is offline (no network error). */
function scheduleConfigCheck() {
  if (configRecheckTimer !== null) return
  configRecheckTimer = setTimeout(function () {
    configRecheckTimer = null
    void connect()
  }, BRIDGE_OFFLINE_RECHECK_MS)
}

/** Cancel a pending local config poll. */
function clearConfigCheck() {
  if (configRecheckTimer === null) return
  clearTimeout(configRecheckTimer)
  configRecheckTimer = null
}

/** Ensure the bridge is connecting; used by the keepalive alarm. */
async function ensureConnected() {
  if (bridgeUrl === '') {
    await bootstrap()
  }
  if (socket !== null && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return
  await connect()
}

/** Close the current socket without scheduling an automatic reconnect. */
function closeSocket() {
  clearReconnectTimer()
  clearConfigCheck()
  const ws = socket
  socket = null
  connected = false
  socketErrored = false
  if (ws !== null) {
    try {
      ws.close(1000, 'client reconnect')
    } catch (error) {}
  }
}

/**
 * Send one JSON payload on the bridge, silently dropping it when offline.
 * @param {object} payload JSON-serializable message.
 * @returns {boolean} whether the payload was queued on an open socket.
 */
function sendJson(payload) {
  const ws = socket
  if (ws === null || ws.readyState !== WebSocket.OPEN) return false
  try {
    ws.send(JSON.stringify(payload))
    return true
  } catch (error) {
    return false
  }
}

/**
 * Send an extension-to-Host event (no id).
 * @param {string} name event name.
 * @param {object} data event payload.
 * @returns {boolean} whether it was sent.
 */
function sendEvent(name, data) {
  return sendJson({ event: name, data: data })
}

/**
 * Parse and dispatch one inbound bridge frame.
 * @param {string} text raw WebSocket text frame.
 */
function handleFrame(text) {
  let message = null
  try {
    message = JSON.parse(text)
  } catch (error) {
    return
  }
  if (message === null || typeof message !== 'object') return
  if (message.id === undefined || message.id === null) return
  void respondToRequest(message)
}

/**
 * Execute one bridge request and reply once, whether it succeeds or fails.
 * @param {Record<string, any>} message parsed request.
 * @returns {Promise<void>} resolves after replying (or after dropping the reply).
 */
async function respondToRequest(message) {
  let reply
  try {
    const result = await dispatch(message.op, message.args)
    reply = { id: message.id, ok: true, result: result === undefined ? null : result }
  } catch (error) {
    reply = { id: message.id, ok: false, error: errorMessage(error) }
    const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
    if (code !== '') reply.code = code
  }
  sendJson(reply)
}

/**
 * Run one bridge op handler.
 * @param {unknown} op bridge op name.
 * @param {unknown} args request arguments.
 * @returns {Promise<any>} JSON-serializable result.
 */
async function dispatch(op, args) {
  const name = typeof op === 'string' ? op : ''
  if (name === '' || !Object.prototype.hasOwnProperty.call(HANDLERS, name) || typeof HANDLERS[name] !== 'function') {
    throw opError('unknown op "' + name + '"', 'UNKNOWN_OP')
  }
  const input = args !== null && typeof args === 'object' ? args : {}
  return await HANDLERS[name](input)
}

/**
 * Build an Error carrying a protocol error code.
 * @param {string} message human-readable detail.
 * @param {string} [code] machine-readable code.
 * @returns {Error} error to throw.
 */
function opError(message, code) {
  const error = new Error(message)
  if (typeof code === 'string' && code !== '') error.code = code
  return error
}

/**
 * Render any thrown value as a human-readable string.
 * @param {unknown} error thrown value.
 * @returns {string} message.
 */
function errorMessage(error) {
  if (error === null || error === undefined) return 'unknown error'
  if (typeof error === 'string') return error
  if (typeof error.message === 'string' && error.message !== '') return error.message
  try {
    return JSON.stringify(error)
  } catch (error2) {
    return String(error)
  }
}

/**
 * Validate a required string argument.
 * @param {unknown} value raw value.
 * @param {string} message failure detail.
 * @returns {string} validated string.
 */
function requireString(value, message) {
  if (typeof value !== 'string' || value === '') throw opError(message, 'BAD_ARGUMENT')
  return value
}

/**
 * Validate a tab id argument.
 * @param {unknown} value raw value.
 * @returns {number} non-negative integer tab id.
 */
function requireTabId(value) {
  const tabId = Number(value)
  if (!Number.isInteger(tabId) || tabId < 0) throw opError('tabId must be a non-negative integer', 'BAD_ARGUMENT')
  return tabId
}

/**
 * Project a chrome.tabs.Tab into the compact wire shape.
 * @param {chrome.tabs.Tab | null | undefined} tab tab record.
 * @returns {object} compact tab.
 */
function summaryTab(tab) {
  const input = tab !== null && tab !== undefined && typeof tab === 'object' ? tab : {}
  return {
    id: typeof input.id === 'number' ? input.id : -1,
    windowId: typeof input.windowId === 'number' ? input.windowId : -1,
    active: input.active === true,
    title: typeof input.title === 'string' ? input.title : '',
    url: typeof input.url === 'string' ? input.url : '',
    pinned: input.pinned === true,
  }
}

/**
 * Whether a tab may be exposed by tabs.list.
 * @param {chrome.tabs.Tab} tab tab record.
 * @returns {boolean} true when listable.
 */
function isListableTab(tab) {
  const url = tab !== null && tab !== undefined && typeof tab === 'object' && typeof tab.url === 'string' ? tab.url : ''
  if (url === 'about:blank') return true
  if (url.includes(WEBSTORE_URL_MARKER)) return false
  for (let index = 0; index < BLOCKED_TAB_URL_PREFIXES.length; index += 1) {
    if (url.startsWith(BLOCKED_TAB_URL_PREFIXES[index])) return false
  }
  return true
}

/**
 * Activate a tab and focus its window, restoring a minimized window.
 *
 * CDP input events are dropped for a tab whose window is minimized or fully
 * occluded, so the Host raises the controlled window before every real input.
 * @param {number} tabId tab to activate.
 * @returns {Promise<object>} compact activated tab.
 */
async function activateTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true })
  if (tab !== null && tab !== undefined && typeof tab.windowId === 'number') {
    try {
      const current = await chrome.windows.get(tab.windowId)
      if (current !== null && current !== undefined && current.state === 'minimized') {
        await chrome.windows.update(tab.windowId, { state: 'normal' })
      }
    } catch (error) {}
    try {
      await chrome.windows.update(tab.windowId, { focused: true })
    } catch (error) {}
  }
  return tab
}

/**
 * Inject one page op into frame 0 of a tab.
 * @param {number} tabId target tab.
 * @param {string} opName key in OPS.
 * @param {object} arg plain argument object.
 * @returns {Promise<any>} injected result, or null when Chrome returned nothing.
 */
async function injectInFrame0(tabId, opName, arg) {
  const injections = await chrome.scripting.executeScript({
    target: { tabId: tabId, frameIds: [0] },
    world: 'ISOLATED',
    func: OPS[opName],
    args: [arg === undefined ? {} : arg],
  })
  if (!Array.isArray(injections) || injections.length === 0) return null
  return injections[0].result
}

/**
 * Attach the debugger to a tab, translating the busy case into DEBUGGER_BUSY.
 * @param {number} tabId target tab.
 * @returns {Promise<void>} resolves when attached (or already attached).
 */
async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return
  try {
    await chrome.debugger.attach({ tabId: tabId }, DEBUGGER_PROTOCOL)
    attachedTabs.add(tabId)
  } catch (error) {
    const message = errorMessage(error)
    if (/another debugger is already attached|debugger is already attached/i.test(message)) {
      throw opError('another debugger is already attached to tab ' + tabId + ': ' + message, 'DEBUGGER_BUSY')
    }
    throw error
  }
}

/**
 * Detach the debugger from a tab, ignoring "not attached" failures.
 * @param {number} tabId target tab.
 * @returns {Promise<void>} resolves after the attempt.
 */
async function detachDebugger(tabId) {
  try {
    await chrome.debugger.detach({ tabId: tabId })
  } catch (error) {}
  attachedTabs.delete(tabId)
}

/**
 * Hide the overlay and detach the debugger, then clear the controlled tab.
 * @param {number} tabId tab to release.
 * @returns {Promise<void>} resolves after best-effort release.
 */
async function releaseTab(tabId) {
  try {
    await injectInFrame0(tabId, 'overlay', { show: false })
  } catch (error) {}
  await detachDebugger(tabId)
  if (controlledTabId === tabId) {
    controlledTabId = null
    await persistControlledTab()
  }
}

/** @returns {Promise<object>} pong payload. */
async function pingOp() {
  return { pong: true, t: Date.now() }
}

/** @returns {Promise<object>} extension identity. */
async function versionOp() {
  return {
    version: chrome.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
  }
}

/** @returns {Promise<{ tabs: object[] }>} listable tabs, without privileged pages. */
async function tabsListOp() {
  const all = await chrome.tabs.query({})
  const tabs = []
  for (let index = 0; index < all.length; index += 1) {
    if (!isListableTab(all[index])) continue
    tabs.push(summaryTab(all[index]))
  }
  return { tabs: tabs }
}

/**
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ tab: object }>} activated tab.
 */
async function tabActivateOp(args) {
  const tabId = requireTabId(args.tabId)
  const tab = await activateTab(tabId)
  return { tab: summaryTab(tab) }
}

/**
 * Claim a tab: release the previous one, activate, attach, and show the overlay.
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<object>} claim outcome.
 */
async function tabClaimOp(args) {
  const tabId = requireTabId(args.tabId)
  if (controlledTabId !== null && controlledTabId !== tabId) {
    try {
      await releaseTab(controlledTabId)
    } catch (error) {}
  }
  const tab = await activateTab(tabId)

  let debuggerAttached = false
  let debuggerError = ''
  try {
    await attachDebugger(tabId)
    debuggerAttached = true
  } catch (error) {
    debuggerError = errorMessage(error)
  }

  let overlayResult = { shown: false }
  try {
    const injected = await injectInFrame0(tabId, 'overlay', { show: true })
    if (injected !== null && typeof injected === 'object') overlayResult = injected
  } catch (error) {
    overlayResult = { shown: false, error: errorMessage(error) }
  }

  controlledTabId = tabId
  await persistControlledTab()

  const result = {
    tab: summaryTab(tab),
    debuggerAttached: debuggerAttached,
    overlay: overlayResult,
  }
  if (debuggerError !== '') result.debuggerError = debuggerError
  return result
}

/**
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ released: true }>} release acknowledgement.
 */
async function tabReleaseOp(args) {
  const tabId = requireTabId(args.tabId)
  await releaseTab(tabId)
  return { released: true }
}

/**
 * @param {{ url?: unknown, active?: unknown }} args request args.
 * @returns {Promise<{ tab: object }>} created tab.
 */
async function tabsCreateOp(args) {
  const url = typeof args.url === 'string' && args.url !== '' ? args.url : 'about:blank'
  const active = args.active !== false
  const tab = await chrome.tabs.create({ url: url, active: active })
  return { tab: summaryTab(tab) }
}

/**
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ closed: true }>} close acknowledgement.
 */
async function tabCloseOp(args) {
  const tabId = requireTabId(args.tabId)
  await chrome.tabs.remove(tabId)
  attachedTabs.delete(tabId)
  if (controlledTabId === tabId) {
    controlledTabId = null
    await persistControlledTab()
  }
  return { closed: true }
}

/**
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ frames: object[] }>} frame inventory for the tab.
 */
async function framesListOp(args) {
  const tabId = requireTabId(args.tabId)
  let tab = null
  try {
    tab = await chrome.tabs.get(tabId)
  } catch (error) {
    tab = null
  }
  // A stale controlled-tab id must be reported as an error; otherwise the Host
  // keeps using a tab that no longer exists and Chrome fails later with
  // "No tab with given id".
  if (tab === null) throw opError('No tab with id ' + tabId, 'TAB_GONE')
  let frames = null
  try {
    frames = await chrome.webNavigation.getAllFrames({ tabId: tabId })
  } catch (error) {
    frames = null
  }
  if (!Array.isArray(frames) || frames.length === 0) {
    const fallbackUrl = tab !== null && tab !== undefined && typeof tab.url === 'string' ? tab.url : ''
    frames = [{ frameId: 0, parentFrameId: -1, url: fallbackUrl }]
  }
  return {
    tab: summaryTab(tab),
    frames: frames.map(function (frame) {
      const record = frame !== null && typeof frame === 'object' ? frame : {}
      return {
        frameId: typeof record.frameId === 'number' ? record.frameId : 0,
        parentFrameId: typeof record.parentFrameId === 'number' ? record.parentFrameId : -1,
        url: typeof record.url === 'string' ? record.url : '',
        isTop: record.frameId === 0,
      }
    }),
  }
}

/**
 * Run one injected page op through chrome.scripting.executeScript.
 * @param {{ tabId?: unknown, op?: unknown, arg?: unknown, frameId?: unknown, allFrames?: unknown }} args request args.
 * @returns {Promise<{ results: object[], error?: string, code?: string }>} per-frame results.
 */
async function frameExecOp(args) {
  const tabId = requireTabId(args.tabId)
  const opName = requireString(args.op, 'frame.exec requires op')
  if (!Object.prototype.hasOwnProperty.call(OPS, opName) || typeof OPS[opName] !== 'function') {
    throw opError('unknown page op "' + opName + '"', 'UNKNOWN_OP')
  }
  const frameArg = args.arg !== null && typeof args.arg === 'object' ? args.arg : {}
  const target = typeof args.frameId === 'number'
    ? { tabId: tabId, frameIds: [args.frameId] }
    : { tabId: tabId, allFrames: args.allFrames !== false }
  try {
    const injections = await chrome.scripting.executeScript({
      target: target,
      world: 'ISOLATED',
      func: OPS[opName],
      args: [frameArg],
    })
    const results = []
    if (Array.isArray(injections)) {
      for (let index = 0; index < injections.length; index += 1) {
        const injection = injections[index]
        results.push({
          frameId: injection !== null && injection !== undefined && typeof injection.frameId === 'number'
            ? injection.frameId
            : 0,
          ok: true,
          result: injection !== null && injection !== undefined && injection.result !== undefined
            ? injection.result
            : null,
        })
      }
    }
    return { results: results }
  } catch (error) {
    return {
      results: [],
      error: errorMessage(error),
      code: 'INJECTION_FAILED',
    }
  }
}

/**
 * Send one raw CDP command, attaching the debugger when needed.
 * @param {{ tabId?: unknown, method?: unknown, params?: unknown }} args request args.
 * @returns {Promise<{ result: any }>} CDP result.
 */
async function cdpSendOp(args) {
  const tabId = requireTabId(args.tabId)
  const method = requireString(args.method, 'cdp.send requires a method')
  const params = args.params !== null && typeof args.params === 'object' ? args.params : {}
  await attachDebugger(tabId)
  let result
  try {
    result = await chrome.debugger.sendCommand({ tabId: tabId }, method, params)
  } catch (error) {
    const message = errorMessage(error)
    if (/not attached|detached|no tab with given id|no target/i.test(message)) {
      attachedTabs.delete(tabId)
      await attachDebugger(tabId)
      result = await chrome.debugger.sendCommand({ tabId: tabId }, method, params)
    } else {
      throw error
    }
  }
  return { result: result === undefined ? null : result }
}

/**
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ detached: true }>} detach acknowledgement.
 */
async function cdpDetachOp(args) {
  const tabId = requireTabId(args.tabId)
  await detachDebugger(tabId)
  return { detached: true }
}

/**
 * Capture the visible area of one tab's window as a PNG data URL.
 *
 * Fallback only: the Host prefers `Page.captureScreenshot` through the debugger,
 * which keeps working for background tabs and full-page clips.
 * @param {{ tabId?: unknown }} args request args.
 * @returns {Promise<{ dataUrl: string }>} captured image.
 */
async function tabsScreenshotOp(args) {
  const tabId = requireTabId(args.tabId)
  const tab = await chrome.tabs.get(tabId)
  try {
    await chrome.tabs.update(tabId, { active: true })
  } catch (error) {}
  if (tab !== null && tab !== undefined && typeof tab.windowId === 'number') {
    try {
      await chrome.windows.update(tab.windowId, { focused: true })
    } catch (error) {}
  }
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
  if (typeof dataUrl !== 'string' || dataUrl === '') throw new Error('captureVisibleTab returned no image')
  return { dataUrl: dataUrl }
}

/** Bridge op handlers, keyed by the protocol `op` value. */
const HANDLERS = {
  ping: pingOp,
  version: versionOp,
  'tabs.list': tabsListOp,
  'tabs.screenshot': tabsScreenshotOp,
  'tab.activate': tabActivateOp,
  'tab.claim': tabClaimOp,
  'tab.release': tabReleaseOp,
  'tabs.create': tabsCreateOp,
  'tab.close': tabCloseOp,
  'frames.list': framesListOp,
  'frame.exec': frameExecOp,
  'cdp.send': cdpSendOp,
  'cdp.detach': cdpDetachOp,
}

/**
 * Stop button pressed inside the page overlay: tell the Host and release the tab.
 * @param {chrome.runtime.MessageSender} sender message sender.
 * @param {Record<string, any>} message extension message.
 * @returns {Promise<void>} resolves after event and release attempts.
 */
async function handleTakeoverStop(sender, message) {
  let tabId = null
  if (sender !== null && sender !== undefined && typeof sender === 'object'
    && sender.tab !== null && sender.tab !== undefined && typeof sender.tab.id === 'number') {
    tabId = sender.tab.id
  }
  if (tabId === null && message !== null && typeof message === 'object' && typeof message.tabId === 'number') {
    tabId = message.tabId
  }
  if (tabId === null) return
  sendEvent('takeover', { tabId: tabId })
  try {
    await releaseTab(tabId)
  } catch (error) {}
}

/**
 * Options page: report the current bridge state.
 * @param {(response: object) => void} sendResponse response callback.
 * @returns {Promise<void>} resolves after responding.
 */
async function handleStatusMessage(sendResponse) {
  try {
    await bootstrap()
    sendResponse({ connected: connected, url: bridgeUrl, controlledTabId: controlledTabId })
  } catch (error) {
    try {
      sendResponse({ connected: false, url: bridgeUrl, controlledTabId: controlledTabId })
    } catch (error2) {}
  }
}

/**
 * Options page: save a new URL, close the old socket, and reconnect.
 * @param {Record<string, any>} message extension message.
 * @param {(response: object) => void} sendResponse response callback.
 * @returns {Promise<void>} resolves after responding.
 */
async function handleReconnectMessage(message, sendResponse) {
  try {
    await bootstrap()
    const requested = message !== null && typeof message === 'object' && typeof message.url === 'string'
      ? message.url.trim()
      : ''
    if (requested !== '') await chrome.storage.local.set({ [STORAGE_BRIDGE_URL]: requested })
    else await chrome.storage.local.remove(STORAGE_BRIDGE_URL)
    closeSocket()
    bridgeUrl = requested !== '' ? requested : await resolveBridgeUrl()
    reconnectAttempt = 0
    if (bridgeUrl === '') {
      await setBadge('SET')
      sendResponse({ ok: true, url: '', connected: false })
      return
    }
    await connect()
    sendResponse({ ok: true, url: bridgeUrl, connected: connected })
  } catch (error) {
    try {
      sendResponse({ ok: false, connected: false, error: errorMessage(error) })
    } catch (error2) {}
  }
}

/**
 * Options page: connect if needed and report whether the socket opened.
 * @param {(response: object) => void} sendResponse response callback.
 * @returns {Promise<void>} resolves after responding.
 */
async function handleTestMessage(sendResponse) {
  try {
    await bootstrap()
    if (bridgeUrl === '') {
      sendResponse({ ok: false, url: '', connected: false, error: 'bridge URL is not configured' })
      return
    }
    const startedAt = Date.now()
    await connect()
    const deadline = Date.now() + CONNECTION_PROBE_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (connected && socket !== null && socket.readyState === WebSocket.OPEN) {
        sendResponse({ ok: true, url: bridgeUrl, connected: true, latencyMs: Date.now() - startedAt })
        return
      }
      if (socket === null && reconnectTimer === null && configRecheckTimer === null) await connect()
      await sleep(100)
    }
    sendResponse({
      ok: false,
      url: bridgeUrl,
      connected: connected,
      error: 'could not connect within ' + Math.round(CONNECTION_PROBE_TIMEOUT_MS / 1000) + 's',
    })
  } catch (error) {
    try {
      sendResponse({ ok: false, connected: false, url: bridgeUrl, error: errorMessage(error) })
    } catch (error2) {}
  }
}

/**
 * Wait one wall-clock interval.
 * @param {number} ms milliseconds.
 * @returns {Promise<void>} resolves after the delay.
 */
function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

// ---------------------------------------------------------------------------
// Event wiring (registered synchronously so service-worker wake-ups work).
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message === null || typeof message !== 'object') return false
  const type = typeof message.type === 'string' ? message.type : ''
  if (type === 'dsh-status') {
    void handleStatusMessage(sendResponse)
    return true
  }
  if (type === 'dsh-reconnect') {
    void handleReconnectMessage(message, sendResponse)
    return true
  }
  if (type === 'dsh-test') {
    void handleTestMessage(sendResponse)
    return true
  }
  if (type === 'dsh-takeover-stop') {
    void handleTakeoverStop(sender, message).then(function () {
      try {
        sendResponse({ ok: true })
      } catch (error) {}
    })
    return true
  }
  return false
})

chrome.debugger.onEvent.addListener(function (source, method, params) {
  if (method !== 'Page.javascriptDialogOpening') return
  if (source === null || source === undefined || typeof source.tabId !== 'number') return
  sendEvent('cdp', {
    tabId: source.tabId,
    method: method,
    params: params === undefined ? {} : params,
  })
})

chrome.debugger.onDetach.addListener(function (source) {
  if (source === null || source === undefined || typeof source.tabId !== 'number') return
  attachedTabs.delete(source.tabId)
})

chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
  const info = changeInfo !== null && typeof changeInfo === 'object' ? changeInfo : {}
  const hasStatus = typeof info.status === 'string'
  const hasUrl = typeof info.url === 'string'
  if (!hasStatus && !hasUrl) return
  sendEvent('tab.updated', {
    tabId: tabId,
    status: hasStatus ? info.status : (tab !== null && tab !== undefined && typeof tab.status === 'string' ? tab.status : ''),
    url: hasUrl ? info.url : (tab !== null && tab !== undefined && typeof tab.url === 'string' ? tab.url : ''),
    title: tab !== null && tab !== undefined && typeof tab.title === 'string' ? tab.title : '',
  })
  // A completed navigation replaces the document and with it the injected
  // control banner; put the banner back so the user always sees who is driving.
  if (hasStatus && info.status === 'complete' && controlledTabId === tabId) {
    void injectInFrame0(tabId, 'overlay', { show: true }).catch(function () {})
  }
})

chrome.tabs.onRemoved.addListener(function (tabId) {
  attachedTabs.delete(tabId)
  if (controlledTabId === tabId) {
    controlledTabId = null
    void persistControlledTab()
  }
})

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm === null || alarm === undefined || alarm.name !== KEEPALIVE_ALARM) return
  void ensureConnected()
})

chrome.runtime.onInstalled.addListener(function () {
  void bootstrap()
})

chrome.runtime.onStartup.addListener(function () {
  void bootstrap()
})

void bootstrap()
