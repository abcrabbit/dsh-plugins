/**
 * Generate a personal-WeChat (iLink) login QR page and capture the bot token.
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/ilink-login-qr.mjs
 *
 * Writes `weixin-login-qr.html` (open it and scan with the WeChat mobile app)
 * and keeps long-polling `get_qrcode_status` for up to five minutes. When the
 * phone confirms, the bot token is written to `data/weixin-login.json` so the
 * plugin can pick it up.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { pollLoginStatus, requestLoginQr } from '../ilink.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = join(HERE, '..')
const DATA_DIR = join(PACKAGE_DIR, 'data')
const HTML_PATH = join(PACKAGE_DIR, 'weixin-login-qr.html')
const STATUS_PATH = join(DATA_DIR, 'weixin-login.json')
const VENDOR = join(PACKAGE_DIR, 'vendor', 'qrcode-generator.min.js')
const TIMEOUT_MS = 5 * 60 * 1000

/** Persist the login status for the plugin/settings page. */
function writeStatus(status) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(STATUS_PATH, JSON.stringify({ ...status, at: Date.now() }, null, 2) + '\n', 'utf8')
}

/** Render the QR login URL as SVG using the vendored qrcode-generator. */
function renderQrSvg(text) {
  const code = readFileSync(VENDOR, 'utf8').replace(/^\uFEFF/, '')
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox)
  const qr = sandbox.qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createSvgTag({ cellSize: 8, margin: 4, scalable: true })
}

const session = await requestLoginQr()
console.log('INFO  qrcode=' + session.qrcode)
console.log('INFO  scan URL=' + session.qrUrl)

const svg = renderQrSvg(session.qrUrl)
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>个人微信登录 · DSH 微信桥接</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f5f6f7; color: #111; font-family: system-ui, "Microsoft YaHei", sans-serif; }
  .card { background: #fff; border-radius: 18px; padding: 28px 32px 24px; box-shadow: 0 10px 30px rgba(0,0,0,.08);
          text-align: center; max-width: 520px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .sub { color: #666; font-size: 13px; margin: 0 0 18px; line-height: 1.6; }
  .qr svg { width: 340px; height: 340px; display: block; margin: 0 auto; }
  .url { margin-top: 14px; font-size: 11px; color: #999; word-break: break-all; }
  .warn { margin-top: 14px; font-size: 12px; color: #8a6d3b; background: #fcf8e3; border-radius: 8px; padding: 8px 10px; text-align: left; }
  .id { font-size: 11px; color: #bbb; margin-top: 10px; }
</style>
</head>
<body>
  <div class="card">
    <h1>个人微信登录</h1>
    <p class="sub">请用 <b>手机微信</b> 扫一扫下面的二维码，并在手机上确认登录。<br/>
       这是腾讯 iLink / 微信 ClawBot 的官方登录流程，登录后插件会以 bot 身份收发消息。</p>
    <div class="qr">${svg}</div>
    <div class="url">${session.qrUrl}</div>
    <div class="warn">二维码有效期约 5 分钟。扫一扫后请在手机上完成确认；<br/>
      如果提示「暂无资格 / 未开放」，说明该微信账号还没有 ClawBot 灰度资格。</div>
    <div class="id">session: ${session.qrcode}</div>
  </div>
</body>
</html>
`
writeFileSync(HTML_PATH, html, 'utf8')
writeStatus({ status: 'waiting', qrcode: session.qrcode, qrUrl: session.qrUrl, startedAt: Date.now() })
console.log('INFO  login page=' + HTML_PATH)
console.log('INFO  waiting for scan...')

const deadline = Date.now() + TIMEOUT_MS
let lastLogged = ''
while (Date.now() < deadline) {
  let result
  try {
    result = await pollLoginStatus(session.qrcode, { baseUrl: session.baseUrl })
  } catch (error) {
    console.log('WARN  poll failed: ' + (error instanceof Error ? error.message : String(error)))
    await new Promise((resolve) => setTimeout(resolve, 2000))
    continue
  }
  if (result.status === 'confirmed') {
    writeStatus({ status: 'confirmed', qrcode: session.qrcode, botToken: result.botToken, baseUrl: result.baseUrl })
    console.log('PASS  confirmed; bot token saved to ' + STATUS_PATH)
    process.exit(0)
  }
  if (result.status === 'expired' || result.status === 'failed') {
    writeStatus({ status: result.status, qrcode: session.qrcode, message: result.message ?? '二维码已过期' })
    console.log('FAIL  ' + (result.message ?? result.status))
    process.exit(1)
  }
  if (result.rawStatus !== lastLogged) {
    lastLogged = result.rawStatus
    console.log('INFO  status=' + result.rawStatus)
  }
}
writeStatus({ status: 'expired', qrcode: session.qrcode, message: '等待登录超时' })
console.log('FAIL  timeout')
process.exit(1)
