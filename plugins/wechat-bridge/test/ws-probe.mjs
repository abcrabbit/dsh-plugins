/**
 * Live probe for the WeCom long-connection endpoint using the plugin's own
 * WebSocket client (the runtime's global WebSocket is broken here).
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/ws-probe.mjs [dummy|real]
 *
 * `real` reads BotID/Secret from data/config.json and verifies the subscribe
 * handshake; credentials are never printed.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createRawWebSocket } from '../ws-client.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODE = process.argv[2] ?? 'dummy'
const URL = process.env.WECOM_WS_URL ?? 'wss://openws.work.weixin.qq.com'

let botId = 'dummy-bot-id'
let secret = 'dummy-secret'
if (MODE === 'real') {
  const cfg = JSON.parse(readFileSync(join(HERE, '..', 'data', 'config.json'), 'utf8').replace(/^\uFEFF/, ''))
  botId = cfg.inbound.longlink.botId
  secret = cfg.inbound.longlink.secret
  console.log(`INFO  real credentials: botId=${botId.slice(0, 6)}… (len ${botId.length}), secret len ${secret.length}`)
}

console.log(`INFO  connecting ${URL} mode=${MODE}`)
const started = Date.now()
let settled = false
let ws = null
const finish = (code) => {
  if (settled) return
  settled = true
  try { ws?.close() } catch {}
  setTimeout(() => process.exit(code), 200)
}

ws = createRawWebSocket(URL)
ws.on('open', () => {
  console.log(`OPEN  +${Date.now() - started}ms`)
  const reqId = 'sub-' + randomUUID()
  const frame = { cmd: 'aibot_subscribe', headers: { req_id: reqId }, body: { bot_id: botId, secret } }
  ws.send(JSON.stringify(frame))
  console.log(`SENT  aibot_subscribe req_id=${reqId}`)
})
ws.on('message', (text) => {
  console.log(`RECV  +${Date.now() - started}ms ${String(text).slice(0, 600)}`)
  if (String(text).includes('"errcode":0')) {
    console.log('PASS  subscribe acknowledged')
    finish(0)
  }
})
ws.on('error', (error) => {
  console.log(`ERROR +${Date.now() - started}ms ${error instanceof Error ? error.message : String(error)}`)
})
ws.on('close', () => {
  console.log(`CLOSE +${Date.now() - started}ms`)
  finish(settled ? 0 : 1)
})

setTimeout(() => {
  if (!settled) {
    console.log('TIMEOUT 15s without a subscribe acknowledgement')
    finish(2)
  }
}, 15000)
