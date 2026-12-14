/**
 * Pairing UI for the DSH Browser Control extension.
 *
 * Talks to the service worker with `chrome.runtime.sendMessage`:
 * - `{ type: 'dsh-status' }` live connection state;
 * - `{ type: 'dsh-reconnect', url }` save + reconnect;
 * - `{ type: 'dsh-test' }` connect and report whether the socket opened.
 */

/** Cached DOM references. */
const els = {
  input: document.getElementById('bridge-url'),
  save: document.getElementById('save'),
  test: document.getElementById('test'),
  feedback: document.getElementById('feedback'),
  pill: document.getElementById('status-pill'),
  factStatus: document.getElementById('fact-status'),
  factTab: document.getElementById('fact-tab'),
  factSource: document.getElementById('fact-source'),
  factVersion: document.getElementById('fact-version'),
}

/** Polling timer that keeps the status card live while the page is open. */
let pollTimer = null

/**
 * Promise wrapper around chrome.runtime.sendMessage (callback form so a
 * terminated service worker is reported through lastError instead of throwing).
 * @param {object} message message for the service worker.
 * @returns {Promise<any>} response payload, or an `{ok:false,error}` record.
 */
function send(message) {
  return new Promise(function (resolve) {
    try {
      chrome.runtime.sendMessage(message, function (response) {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message })
          return
        }
        resolve(response === undefined ? null : response)
      })
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
}

/**
 * Read the URL saved through the options page.
 * @returns {Promise<string>} saved URL, or ''.
 */
async function readStoredUrl() {
  try {
    const data = await chrome.storage.local.get('bridgeUrl')
    const url = data !== null && typeof data === 'object' ? data.bridgeUrl : ''
    return typeof url === 'string' ? url.trim() : ''
  } catch (error) {
    return ''
  }
}

/**
 * Read the packaged bridge-config.json URL written by the DSH Host at setup.
 * @returns {Promise<string>} packaged URL, or ''.
 */
async function readPackagedUrl() {
  try {
    const response = await fetch(chrome.runtime.getURL('bridge-config.json'), { cache: 'no-store' })
    if (!response.ok) return ''
    const config = await response.json()
    const url = config !== null && typeof config === 'object' && typeof config.url === 'string' ? config.url.trim() : ''
    return url
  } catch (error) {
    return ''
  }
}

/**
 * Update the colored status pill.
 * @param {'on' | 'off' | 'err' | 'set' | 'unknown'} state visual state.
 * @param {string} text label.
 */
function renderPill(state, text) {
  els.pill.className = 'pill pill-' + state
  els.pill.textContent = text
}

/**
 * Apply a dsh-status response to the status card.
 * @param {any} status response payload.
 */
function renderStatus(status) {
  const payload = status !== null && typeof status === 'object' ? status : {}
  const url = typeof payload.url === 'string' ? payload.url : ''
  if (payload.connected === true) {
    renderPill('on', '已连接')
    els.factStatus.textContent = 'Bridge 已连接'
  } else if (url !== '') {
    renderPill('off', '未连接')
    els.factStatus.textContent = 'Bridge 未连接，后台会自动重连'
  } else {
    renderPill('set', '待配对')
    els.factStatus.textContent = '尚未配置 Bridge 地址'
  }
  els.factTab.textContent = typeof payload.controlledTabId === 'number' && payload.controlledTabId >= 0
    ? '标签页 #' + payload.controlledTabId
    : '无'
}

/**
 * Describe where the effective URL came from.
 * @param {string} stored saved URL.
 * @param {string} packaged packaged URL.
 */
function renderSource(stored, packaged) {
  if (stored !== '') els.factSource.textContent = '手动保存的地址'
  else if (packaged !== '') els.factSource.textContent = 'bridge-config.json（自动配对）'
  else els.factSource.textContent = '未配置'
}

/**
 * Show one feedback line.
 * @param {string} text message.
 * @param {'info' | 'ok' | 'bad'} kind tone.
 */
function setFeedback(text, kind) {
  els.feedback.textContent = text
  els.feedback.className = 'feedback feedback-' + kind
}

/**
 * Fetch and render the current service-worker state.
 * @returns {Promise<any>} status payload.
 */
async function refreshStatus() {
  const status = await send({ type: 'dsh-status' })
  renderStatus(status)
  return status
}

/**
 * Save the URL field and trigger a reconnect.
 * @returns {Promise<object | null>} dsh-reconnect response.
 */
async function reconnectWithField() {
  const url = els.input.value.trim()
  return await send({ type: 'dsh-reconnect', url: url })
}

/** Save + connect button handler. */
async function onSave() {
  const url = els.input.value.trim()
  if (url !== '' && !/^wss?:\/\//i.test(url)) {
    setFeedback('地址必须以 ws:// 或 wss:// 开头', 'bad')
    return
  }
  els.save.disabled = true
  setFeedback('正在保存并连接…', 'info')
  const result = await reconnectWithField()
  els.save.disabled = false
  if (result === null || result.ok !== true) {
    setFeedback('保存失败：' + ((result !== null && result.error) || '未知错误'), 'bad')
    return
  }
  await refreshStatus()
  renderSource(await readStoredUrl(), await readPackagedUrl())
  if (result.connected === true) {
    setFeedback('Bridge 已连接', 'ok')
  } else if (url === '') {
    setFeedback('已清空手动地址，改用 bridge-config.json（如有）', 'info')
    setTimeout(function () { void refreshStatus() }, 800)
  } else {
    setFeedback('已保存，正在连接 Bridge…', 'info')
    setTimeout(function () { void refreshStatus() }, 800)
  }
}

/** Test button handler: reconnect with the current field, then wait for the socket. */
async function onTest() {
  const url = els.input.value.trim()
  if (url !== '' && !/^wss?:\/\//i.test(url)) {
    setFeedback('地址必须以 ws:// 或 wss:// 开头', 'bad')
    return
  }
  els.test.disabled = true
  setFeedback('正在测试连接…', 'info')
  const saved = await reconnectWithField()
  if (saved === null || saved.ok !== true) {
    els.test.disabled = false
    setFeedback('测试失败：' + ((saved !== null && saved.error) || '无法保存地址'), 'bad')
    return
  }
  const result = await send({ type: 'dsh-test' })
  els.test.disabled = false
  await refreshStatus()
  renderSource(await readStoredUrl(), await readPackagedUrl())
  if (result !== null && result.ok === true && result.connected === true) {
    const latency = typeof result.latencyMs === 'number' ? '（' + result.latencyMs + ' ms）' : ''
    setFeedback('连接成功' + latency, 'ok')
  } else {
    setFeedback('连接失败：' + ((result !== null && result.error) || 'Bridge 服务器没有响应'), 'bad')
  }
}

/** Start polling and fill in the initial state. */
async function init() {
  els.factVersion.textContent = 'v' + chrome.runtime.getManifest().version
  const stored = await readStoredUrl()
  const packaged = await readPackagedUrl()
  const status = await refreshStatus()
  const statusUrl = status !== null && typeof status.url === 'string' ? status.url : ''
  if (els.input.value === '') els.input.value = statusUrl !== '' ? statusUrl : (stored !== '' ? stored : packaged)
  renderSource(stored, packaged)
  if (pollTimer === null) {
    pollTimer = setInterval(function () { void refreshStatus() }, 2000)
  }
}

els.save.addEventListener('click', function () { void onSave() })
els.test.addEventListener('click', function () { void onTest() })
els.input.addEventListener('keydown', function (event) {
  if (event.key === 'Enter') {
    event.preventDefault()
    void onSave()
  }
})

void init()
