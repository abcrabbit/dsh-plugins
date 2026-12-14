/**
 * Browser discovery, launch, and endpoint probing.
 *
 * A controlled browser must run with `--remote-debugging-port`, and current
 * Chromium refuses that switch together with the default profile directory.
 * The plugin therefore launches a DSH-owned Chromium (Chrome or Edge) with its
 * own persistent `--user-data-dir`, which keeps cookies and logins between
 * sessions while leaving the user's everyday browser untouched. When something
 * already answers on the configured port, that instance is reused instead.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import { fetchJson } from './cdp.js'

/** Interval between `/json/version` probes while waiting for a launch. */
const PROBE_INTERVAL_MS = 250

/**
 * The DSH home directory that owns plugin-private state.
 * @returns {string} absolute directory.
 */
export function resolveDshHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return join(homedir(), '.dsh')
}

/**
 * Candidate browser executables, most Chromium-like first.
 * @param {string} [platformName] `process.platform` override.
 * @returns {string[]} absolute candidate paths.
 */
export function browserCandidates(platformName = platform()) {
  if (platformName === 'win32') {
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    return [
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(localAppData, 'Chromium', 'Application', 'chrome.exe'),
    ]
  }
  if (platformName === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
  ]
}

/**
 * Resolve the executable to drive.
 * @param {string} configured explicit path from plugin config, or an empty string.
 * @returns {string} absolute executable path.
 */
export function resolveBrowserExecutable(configured) {
  if (configured !== '') {
    if (!existsSync(configured)) throw new Error(`配置的浏览器路径不存在: ${configured}`)
    return configured
  }
  for (const candidate of browserCandidates()) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    '没有找到 Chrome 或 Edge。请在插件配置里设置 executablePath 指向 chrome.exe，或先安装 Chrome。',
  )
}

/**
 * Probe the DevTools endpoint of a running Chromium.
 * @param {number} port debugging port.
 * @param {number} [timeoutMs] probe budget.
 * @returns {Promise<any | null>} `/json/version` document, or null when nothing answers.
 */
export async function probeDevtools(port, timeoutMs = 1500) {
  try {
    return await fetchJson(`http://127.0.0.1:${port}/json/version`, timeoutMs)
  } catch {
    return null
  }
}

/**
 * Wait until a launched Chromium exposes its DevTools endpoint.
 * @param {number} port debugging port.
 * @param {number} timeoutMs total budget.
 * @returns {Promise<any>} `/json/version` document with a WebSocket URL.
 */
export async function waitForDevtools(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastError = 'unknown'
  while (Date.now() < deadline) {
    const remaining = Math.max(200, deadline - Date.now())
    const version = await probeDevtools(port, Math.min(1500, remaining))
    if (version !== null) {
      const wsUrl = version.webSocketDebuggerUrl
      if (typeof wsUrl === 'string' && wsUrl !== '') return version
      lastError = 'DevTools 端点没有返回 webSocketDebuggerUrl'
    }
    await sleep(PROBE_INTERVAL_MS)
  }
  throw new Error(`启动浏览器后等待 DevTools 端口 ${port} 超时（${timeoutMs}ms）: ${lastError}`)
}

/**
 * Launch one detached Chromium instance for agent control.
 *
 * The child is detached and unref'ed so the window survives a DSH restart: a
 * later session then attaches to the same persistent profile instead of
 * relaunching.
 * @param {{ executable: string, port: number, profileDir: string, headless: boolean, windowSize: string, startUrl?: string }} options launch settings.
 * @returns {{ pid: number | undefined, executable: string, args: string[], profileDir: string }} launch record.
 */
export function launchBrowser(options) {
  const { executable, port, profileDir, headless, windowSize, startUrl } = options
  mkdirSync(profileDir, { recursive: true })
  const args = [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-search-engine-choice-screen',
    '--disable-features=Translate,MediaRouter',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    `--window-size=${windowSize}`,
    '--window-position=80,60',
    startUrl ?? 'about:blank',
  ]
  if (headless) args.unshift('--headless=new')
  let child
  try {
    child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: false })
  } catch (error) {
    throw new Error(`启动浏览器失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  child.on('error', () => {})
  child.unref()
  return { pid: child.pid, executable, args, profileDir }
}

/**
 * List controllable page targets through the HTTP endpoint.
 * @param {number} port debugging port.
 * @param {number} [timeoutMs] request budget.
 * @returns {Promise<Array<{ id: string, title: string, url: string, type: string }>>} page targets.
 */
export async function listTabs(port, timeoutMs = 5000) {
  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`, timeoutMs)
  if (!Array.isArray(targets)) throw new Error('DevTools /json/list 返回了意外的数据结构')
  return targets
    .filter((target) => target !== null && typeof target === 'object' && target.type === 'page')
    .filter((target) => typeof target.url !== 'string' || !target.url.startsWith('devtools://'))
    .map((target) => ({
      id: String(target.id),
      title: String(target.title ?? ''),
      url: String(target.url ?? ''),
      type: String(target.type ?? 'page'),
    }))
}

/**
 * Resolve the executable to drive, or an empty string when none is installed.
 * @param {string} configured explicit path from plugin config, or an empty string.
 * @returns {string} absolute executable path, or an empty string.
 */
export function findBrowserExecutable(configured) {
  if (configured !== '') return existsSync(configured) ? configured : ''
  for (const candidate of browserCandidates()) {
    if (existsSync(candidate)) return candidate
  }
  return ''
}

/**
 * Launch the user's everyday browser without any automation flags. In extension
 * mode the browser only needs to be running for the installed extension to
 * connect back to the bridge; no profile or debugging switch is involved.
 * @param {string} executable browser executable.
 * @returns {number | undefined} spawned process id.
 */
export function launchBrowserWindow(executable) {
  try {
    const child = spawn(executable, [], { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
    return child.pid
  } catch {
    return undefined
  }
}

/**
 * Reveal a directory in the platform file manager.
 * @param {string} path absolute directory.
 * @returns {boolean} whether a launcher was spawned.
 */
export function openDirectory(path) {
  const platformName = platform()
  const command = platformName === 'win32' ? 'explorer.exe' : platformName === 'darwin' ? 'open' : 'xdg-open'
  try {
    const child = spawn(command, [path], { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

/**
 * Wait one wall-clock interval.
 * @param {number} ms milliseconds.
 * @returns {Promise<void>} resolves after the delay.
 */
export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
