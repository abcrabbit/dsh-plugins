/**
 * Probe for the WeCom scan-to-create endpoints used by the settings page.
 *
 * Run with the DSH Electron binary in Node mode:
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/qr-probe.mjs
 *
 * It only starts a scan session and polls it once (status stays pending until a
 * human scans with the WeCom app), so it never creates a bot by itself.
 */
import { queryQrResult, requestQrCode } from '../wecom-qr.js'

/** Report one check and keep the exit code in sync. */
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ' — ' + detail}`)
  if (!ok) process.exitCode = 1
}

try {
  const session = await requestQrCode({ source: 'dsh-wechat-bridge-selftest' })
  check('GET /ai/qc/generate returns a session', typeof session.scode === 'string' && session.scode !== '')
  check('auth_url is a WeCom URL', /^https:\/\/work\.weixin\.qq\.com\//.test(session.authUrl), session.authUrl.slice(0, 80))
  check('pageUrl carries the scode', session.pageUrl.includes(session.scode), session.pageUrl)

  const result = await queryQrResult(session.scode)
  check('GET /ai/qc/query_result returns a known status', ['pending', 'success', 'failed'].includes(result.status), `status=${result.status} raw=${result.rawStatus}`)
  check('an unscanned session is pending', result.status === 'pending', `raw=${result.rawStatus}`)
  console.log('INFO  scan session:', session.scode, '(expires by itself; nothing to clean up)')
} catch (error) {
  check('scan flow works', false, error instanceof Error ? error.message : String(error))
}
