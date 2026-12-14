/**
 * Bridge identity for the extension link: a fixed loopback port and a bearer
 * token generated once and kept under DSH_HOME.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDshHome } from './chrome.js'

/** Default loopback port of the extension bridge. */
export const DEFAULT_BRIDGE_PORT = 9334

/**
 * Read the stored bridge token, creating one on first use.
 * @param {string} directory plugin data directory under DSH_HOME.
 * @returns {{ token: string, path: string, directory: string, created: boolean }} identity.
 */
export function readOrCreateBridgeToken(directory) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'bridge.json')
  let stored = ''
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.token === 'string') stored = parsed.token
    } catch {
      stored = ''
    }
  }
  if (/^[A-Za-z0-9_-]{20,}$/.test(stored)) {
    return { token: stored, path, directory, created: false }
  }
  const token = randomBytes(24).toString('base64url')
  writeFileSync(path, `${JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  return { token, path, directory, created: true }
}

/**
 * Resolve the plugin data directory under DSH_HOME.
 * @returns {string} absolute directory.
 */
export function bridgeDataDirectory() {
  return join(resolveDshHome(), 'browser-control')
}
