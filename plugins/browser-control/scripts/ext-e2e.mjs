/**
 * End-to-end acceptance test for extension mode.
 *
 * Starts the loopback bridge, writes the extension pairing config, launches a
 * real Chrome with the unpacked extension, and drives a page whose iframe is on
 * a different origin, so cross-origin frame control is exercised for real.
 *
 *   node scripts/ext-e2e.mjs [--keep-browser]
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveExtensionSettings, ExtensionBackend } from '../lib/extension-backend.js'
import { CdpConnection } from '../lib/cdp.js'
import { findBrowserExecutable } from '../lib/chrome.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageDir = join(here, '..')
const extensionDir = join(packageDir, 'extension')
const profileDir = join(packageDir, '.exttest-profile')
const configPath = join(extensionDir, 'bridge-config.json')
const bridgePort = 9345
const token = 'e2e-token-0123456789abcdef'
const httpPort = 8791
const keepBrowser = process.argv.includes('--keep-browser')

let passed = 0
let failed = 0

/**
 * Assert one condition.
 * @param {string} label check name.
 * @param {boolean} condition outcome.
 * @param {unknown} [detail] failure detail.
 */
function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failed += 1
    const suffix = detail === undefined ? '' : ` :: ${String(JSON.stringify(detail)).slice(0, 300)}`
    console.log(`  FAIL ${label}${suffix}`)
  }
}

/**
 * Wait one interval.
 * @param {number} ms milliseconds.
 * @returns {Promise<void>} resolves later.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const mainPage = `<!doctype html><html><head><meta charset="utf-8"><title>BC Main</title></head>
<body style="font-family:sans-serif;margin:24px">
  <h1>Main page</h1>
  <button id="main-btn" onclick="document.getElementById('main-out').textContent='main-clicked'">Main Button</button>
  <div id="main-out">main-idle</div>
  <label for="main-input">Main input</label>
  <input id="main-input" placeholder="main input">
  <label for="main-select">Main select</label>
  <select id="main-select"><option value="one">One</option><option value="two">Two</option></select>
  <div style="height:2200px;background:linear-gradient(#fff,#eef)">tall content</div>
  <iframe id="child" src="http://localhost:${httpPort}/frame" width="640" height="320" style="border:1px solid #888"></iframe>
</body></html>`

const framePage = `<!doctype html><html><head><meta charset="utf-8"><title>BC Frame</title></head>
<body style="font-family:sans-serif;margin:16px;background:#fffbe6">
  <h2>Iframe content</h2>
  <button id="frame-btn" onclick="document.getElementById('frame-out').textContent='iframe-clicked'">Frame Button</button>
  <div id="frame-out">iframe-idle</div>
  <label for="frame-input">Frame input</label>
  <input id="frame-input" placeholder="frame input">
</body></html>`

/** Local fixture server reachable as both 127.0.0.1 and localhost (cross-origin iframe). */
const httpServer = createServer((request, response) => {
  const path = String(request.url ?? '/')
  if (path.startsWith('/frame')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(framePage)
    return
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(mainPage)
})

let chrome = null
let backend = null
let previousConfig = null

try {
  console.log('== fixture server ==')
  await new Promise((resolve) => httpServer.listen(httpPort, resolve))
  check('fixture server listening', true)

  console.log('== bridge ==')
  const settings = resolveExtensionSettings({
    bridgePort,
    launchBrowser: false,
    connectWaitMs: 5000,
    settleMs: 300,
    navigationTimeoutMs: 20000,
  }, { token }, extensionDir)
  backend = new ExtensionBackend(settings, {
    workspaceDirectory: () => join(packageDir, '.exttest-output'),
  })
  const bridge = backend.bridge
  await bridge.start()
  check('bridge listening', bridge.server !== null)

  console.log('== extension config + browser launch ==')
  check('extension manifest present', existsSync(join(extensionDir, 'manifest.json')))
  previousConfig = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null
  writeFileSync(configPath, `${JSON.stringify({ url: `ws://127.0.0.1:${bridgePort}/bridge?token=${encodeURIComponent(token)}` }, null, 2)}\n`, 'utf8')
  const executable = findBrowserExecutable('')
  check('chrome/edge executable found', executable !== '', executable)
  if (existsSync(profileDir)) rmSync(profileDir, { recursive: true, force: true })
  mkdirSync(profileDir, { recursive: true })
  const debugPort = 9445
  chrome = spawn(executable, [
    `--user-data-dir=${profileDir}`,
    '--enable-unsafe-extension-debugging',
    `--remote-debugging-port=${debugPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-features=Translate,MediaRouter',
    '--window-size=1440,960',
    '--window-position=60,40',
    'about:blank',
  ], { stdio: 'ignore', detached: false })
  chrome.on('error', () => {})
  // Chrome 137+ ignores --load-extension; the supported automation path is the
  // CDP Extensions domain, which needs --enable-unsafe-extension-debugging.
  let version = null
  const startDeadline = Date.now() + 20000
  while (Date.now() < startDeadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
      version = await response.json()
      break
    } catch {
      await sleep(200)
    }
  }
  check('chrome devtools endpoint up', version !== null)
  if (version === null) throw new Error('chrome did not start')
  const browser = await CdpConnection.open(version.webSocketDebuggerUrl)
  const loaded = await browser.send('Extensions.loadUnpacked', { path: extensionDir })
  browser.close()
  check('extension loaded unpacked', typeof loaded.id === 'string' && loaded.id !== '', loaded)
  const connected = await bridge.waitForConnection(45000)
  check('extension connected to bridge', connected, bridge.peerInfo)
  if (!connected) throw new Error('extension did not connect; see extension errors in chrome://extensions')

  console.log('== status / start ==')
  const initial = await backend.status()
  check('status reports extension connected', initial.connected === true, initial)
  const started = await backend.start()
  check('start claims a tab', started.controlledTab !== null, started.controlledTab)

  console.log('== open main page ==')
  const mainUrl = `http://127.0.0.1:${httpPort}/main`
  const opened = await backend.open(mainUrl)
  check('opened main url', String(opened.meta?.url ?? '').endsWith('/main'), opened.meta)
  check('main title', opened.meta?.title === 'BC Main', opened.meta?.title)

  console.log('== cross-origin snapshot ==')
  const snapshot = await backend.snapshot({ maxElements: 120, textChars: 400 })
  const lines = Array.isArray(snapshot.elements) ? snapshot.elements : []
  check('main button listed', lines.some((line) => line.includes('Main Button')), lines.slice(0, 8))
  check('main input listed', lines.some((line) => line.includes('Main input')), lines)
  check('main select listed', lines.some((line) => line.includes('combobox') && line.includes('One')), lines)
  check('cross-origin frame header listed', lines.some((line) => /^\[frame f\d+\]/.test(line)), lines)
  check('cross-origin frame button listed', lines.some((line) => /^- f\d+:e\d+ button "Frame Button"/.test(line)), lines)
  check('cross-origin frame input listed', lines.some((line) => /^- f\d+:e\d+ textbox "Frame input"/.test(line)), lines)
  check('main headings include h1', Array.isArray(snapshot.headings) && snapshot.headings.some((heading) => heading.includes('Main page')), snapshot.headings)
  check('snapshot reports one iframe', snapshot.frames === 1, snapshot.frames)
  const frameId = Number(/^- f(\d+):/m.exec(lines.find((line) => /^- f\d+:/.test(line)) ?? '')?.[1] ?? -1)
  check('frame id parsed', Number.isInteger(frameId) && frameId > 0, frameId)

  const mainButtonRef = lines.find((line) => line.includes('Main Button'))?.match(/^- (e\d+)/)?.[1] ?? ''
  const frameButtonRef = lines.find((line) => line.includes('Frame Button'))?.match(/^- (f\d+:e\d+)/)?.[1] ?? ''
  const frameInputRef = lines.find((line) => line.includes('Frame input'))?.match(/^- (f\d+:e\d+)/)?.[1] ?? ''
  const mainInputRef = lines.find((line) => line.includes('Main input'))?.match(/^- (e\d+)/)?.[1] ?? ''
  check('refs extracted', mainButtonRef !== '' && frameButtonRef !== '' && frameInputRef !== '' && mainInputRef !== '', { mainButtonRef, frameButtonRef, frameInputRef, mainInputRef })

  console.log('== clicks ==')
  const mainClick = await backend.click({ ref: mainButtonRef })
  check('main click reports element', mainClick.clicked.name === 'Main Button', mainClick.clicked)
  const mainOut = await backend.evaluate("document.getElementById('main-out').textContent")
  check('main click handler ran', mainOut.value === 'main-clicked', mainOut)

  const frameClick = await backend.click({ ref: frameButtonRef })
  check('frame click reports frame', frameClick.clicked.frame === frameId, frameClick.clicked)
  const frameFound = await backend.wait({ text: 'iframe-clicked', timeoutMs: 4000 })
  check('cross-origin click handler ran', frameFound.found === true, frameFound)

  console.log('== typing ==')
  const mainTyped = await backend.type({ ref: mainInputRef, text: 'hello main', clear: true, submit: false })
  check('main input value', mainTyped.typed.value === 'hello main', mainTyped.typed)
  const frameTyped = await backend.type({ ref: frameInputRef, text: 'hello frame', clear: true, submit: false })
  check('frame input value', frameTyped.typed.value === 'hello frame', frameTyped.typed)

  const afterType = await backend.snapshot({ maxElements: 120 })
  check('frame value visible in snapshot', afterType.elements.some((line) => /f\d+:e\d+ textbox "Frame input" = "hello frame"/.test(line)), afterType.elements)

  console.log('== select ==')
  const afterTyping = await backend.snapshot({ maxElements: 120 })
  const selectRef = afterTyping.elements.find((line) => line.includes('combobox'))?.match(/^- (e\d+)/)?.[1] ?? ''
  const selected = await backend.type({ ref: selectRef, text: 'Two', clear: false, submit: false })
  check('select picked option', selected.typed.kind === 'select' && selected.typed.value === 'two', selected.typed)

  console.log('== scroll ==')
  const scrolled = await backend.scroll({ direction: 'down', amount: 900 })
  const scrollY = await backend.evaluate('Math.round(window.scrollY)')
  check('page scrolled', Number(scrollY.value) > 300, { scrollY: scrollY.value, method: scrolled.scroll?.method })
  await backend.scroll({ direction: 'top' })
  const topY = await backend.evaluate('Math.round(window.scrollY)')
  check('scroll top resets', Number(topY.value) === 0, topY)

  console.log('== wait ==')
  const waitText = await backend.wait({ text: 'tall content', timeoutMs: 3000 })
  check('wait finds main text', waitText.found === true, waitText)
  const waitMissing = await backend.wait({ text: 'not-present-xyz', timeoutMs: 600 })
  check('wait times out', waitMissing.found === false, waitMissing)

  console.log('== eval ==')
  const sum = await backend.evaluate('1 + 1')
  check('eval in main frame', sum.value === 2, sum)
  let threw = false
  try {
    await backend.evaluate('throw new Error("boom")')
  } catch (error) {
    threw = String(error.message).includes('boom')
  }
  check('eval error propagates', threw)

  console.log('== screenshot ==')
  const shot = await backend.screenshot({ directory: join(packageDir, '.exttest-output') })
  check('viewport screenshot written', existsSync(shot.path) && statSync(shot.path).size > 1000, shot)
  const fullShot = await backend.screenshot({ fullPage: true, directory: join(packageDir, '.exttest-output') })
  check('full page screenshot written', existsSync(fullShot.path) && statSync(fullShot.path).size > 1000, fullShot)
  check('full page is larger', statSync(fullShot.path).size > statSync(shot.path).size, {
    viewport: statSync(shot.path).size,
    full: statSync(fullShot.path).size,
  })

  console.log('== tabs ==')
  const beforeTabs = await backend.tabs()
  check('tabs listed', beforeTabs.length >= 1, beforeTabs)
  await backend.newTab(`http://127.0.0.1:${httpPort}/frame`)
  const afterNew = await backend.tabs()
  check('new tab added', afterNew.length === beforeTabs.length + 1, afterNew.length)
  await backend.switchTab(1)
  check('switched back to first tab', (await backend.evaluate('document.title')).value === 'BC Main')
  const closed = await backend.closeTab(afterNew.length)
  check('closing a tab works', closed.remaining === beforeTabs.length, closed)

  console.log('== history ==')
  await backend.open(`http://127.0.0.1:${httpPort}/frame`)
  const back = await backend.history('back')
  check('history back returns to main', String(back.meta?.url ?? '').endsWith('/main'), back.meta?.url)
  const forward = await backend.history('forward')
  check('history forward returns to frame', String(forward.meta?.url ?? '').endsWith('/frame'), forward.meta?.url)

  console.log('== reload ==')
  const reloaded = await backend.reload()
  check('reload keeps frame page', reloaded.meta?.title === 'BC Frame', reloaded.meta?.title)

  console.log('== release ==')
  const released = await backend.closeBrowser()
  check('release reports released', released.released === true, released)
  const statusAfter = await backend.status()
  check('no controlled tab after release', statusAfter.controlledTab === null, statusAfter.controlledTab)
} catch (error) {
  failed += 1
  console.error('unexpected failure:', error)
} finally {
  try {
    backend?.dispose()
  } catch {}
  if (previousConfig === null) {
    if (existsSync(configPath)) rmSync(configPath, { force: true })
  } else {
    writeFileSync(configPath, previousConfig, 'utf8')
  }
  if (chrome !== null && !keepBrowser) {
    try {
      spawnSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {}
    await sleep(800)
    try {
      if (existsSync(profileDir)) rmSync(profileDir, { recursive: true, force: true })
    } catch {}
  }
  await new Promise((resolve) => httpServer.close(() => resolve(undefined)))
  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}
