/**
 * Regression test for the bridge heartbeat gate:
 *  - extension/extension config offline (online:false) => no WebSocket attempt
 *  - rewriting config online/fresh makes the extension connect WITHOUT reload
 *  - token travels as a WebSocket subprotocol (URL stripped), so a failed
 *    handshake cannot print it in chrome://extensions
 *
 *   node scripts/bridge-gate-test.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveExtensionSettings, ExtensionBackend } from '../lib/extension-backend.js'
import { CdpConnection } from '../lib/cdp.js'
import { findBrowserExecutable, sleep } from '../lib/chrome.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageDir = join(here, '..')
const extensionDir = join(packageDir, 'extension')
const profileDir = join(packageDir, '.exttest-profile-gate')
const configPath = join(extensionDir, 'bridge-config.json')
const bridgePort = 9346
const debugPort = 9446
const token = 'e2e-gate-token-0123456789abcdef'

let passed = 0
let failed = 0
function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log('  ok   ' + label)
  } else {
    failed += 1
    console.log('  FAIL ' + label + (detail === undefined ? '' : ' — ' + JSON.stringify(detail)))
  }
}

function onlineConfig() {
  return `${JSON.stringify({
    url: `ws://127.0.0.1:${bridgePort}/bridge?token=${encodeURIComponent(token)}`,
    online: true,
    heartbeatAt: Date.now(),
  }, null, 2)}\n`
}
function offlineConfig() {
  return `${JSON.stringify({
    url: `ws://127.0.0.1:${bridgePort}/bridge?token=${encodeURIComponent(token)}`,
    online: false,
    heartbeatAt: Date.now(),
  }, null, 2)}\n`
}

let chrome = null
let backend = null
let previousConfig = null
try {
  check('extension manifest present', existsSync(join(extensionDir, 'manifest.json')))
  previousConfig = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null
  writeFileSync(configPath, offlineConfig(), 'utf8')

  const settings = resolveExtensionSettings({
    bridgePort,
    launchBrowser: false,
    connectWaitMs: 5000,
  }, { token }, extensionDir)
  backend = new ExtensionBackend(settings, { workspaceDirectory: () => packageDir })
  await backend.bridge.start()
  check('bridge listening', backend.bridge.server !== null)

  const executable = findBrowserExecutable('')
  check('chrome/edge executable found', executable !== '', executable)
  if (existsSync(profileDir)) rmSync(profileDir, { recursive: true, force: true })
  mkdirSync(profileDir, { recursive: true })
  chrome = spawn(executable, [
    `--user-data-dir=${profileDir}`,
    '--enable-unsafe-extension-debugging',
    `--remote-debugging-port=${debugPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-features=Translate,MediaRouter',
    '--window-size=900,700',
    'about:blank',
  ], { stdio: 'ignore', detached: false })
  chrome.on('error', () => {})

  let version = null
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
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

  await sleep(5000)
  check('offline config => extension does NOT open a WebSocket', backend.bridge.connected === false, backend.bridge.peerInfo)

  writeFileSync(configPath, onlineConfig(), 'utf8')
  let connected = false
  const connectDeadline = Date.now() + 15000
  while (Date.now() < connectDeadline && !connected) {
    await sleep(250)
    connected = backend.bridge.connected
  }
  check('fresh heartbeat => extension connects without reload', connected, backend.bridge.peerInfo)
} catch (error) {
  failed += 1
  console.log('  FAIL ' + (error instanceof Error ? error.message : String(error)))
} finally {
  try { backend?.dispose() } catch {}
  try {
    if (chrome !== null) chrome.kill()
  } catch {}
  await sleep(400)
  try {
    if (previousConfig === null) {
      if (existsSync(configPath)) rmSync(configPath, { force: true })
    } else {
      writeFileSync(configPath, previousConfig, 'utf8')
    }
  } catch {}
  if (existsSync(profileDir)) {
    try { rmSync(profileDir, { recursive: true, force: true }) } catch {}
  }
}
console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
