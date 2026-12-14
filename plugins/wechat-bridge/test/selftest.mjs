/**
 * Local self-test for the WeChat bridge plugin.
 *
 * It reads the plugin's own `data/config.json`, then speaks the same protocol
 * as WeCom: URL verification (GET echostr), an encrypted smart-robot JSON
 * callback (POST), and the plain `/hook` ingress. A `forward` mode also hosts a
 * temporary `response_url` receiver to verify the whole inbound → DSH session →
 * answer loop.
 *
 * Run with the DSH Electron binary in Node mode:
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/selftest.mjs crypto
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/selftest.mjs forward
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = join(HERE, '..', 'data', 'config.json')
const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
const inbound = config.inbound
const BASE = `http://127.0.0.1:${inbound.port}${inbound.path}`

/** Decode an EncodingAESKey into the 32-byte AES key. */
function aesKeyOf(encodingAESKey) {
  return Buffer.from(encodingAESKey + '=', 'base64')
}

/** SHA1 signature over the four sorted WeCom values. */
function signatureOf(...values) {
  return createHash('sha1').update(values.map(String).sort().join('')).digest('hex')
}

/** Encrypt one plaintext the WeCom way. */
function encrypt(message, receiveId) {
  const key = aesKeyOf(inbound.encodingAESKey)
  const body = Buffer.from(message, 'utf8')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length, 0)
  const raw = Buffer.concat([randomBytes(16), length, body, Buffer.from(receiveId, 'utf8')])
  const padSize = 32 - (raw.length % 32)
  const padded = Buffer.concat([raw, Buffer.alloc(padSize, padSize)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
}

/** Decrypt one WeCom payload; used for the optional passive ack. */
function decrypt(payload) {
  const key = aesKeyOf(inbound.encodingAESKey)
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  decipher.setAutoPadding(false)
  const padded = Buffer.concat([decipher.update(Buffer.from(payload, 'base64')), decipher.final()])
  const last = padded[padded.length - 1]
  const plain = padded.subarray(0, padded.length - last)
  const length = plain.readUInt32BE(16)
  return plain.subarray(20, 20 + length).toString('utf8')
}

/** Build URL query parameters for one callback. */
function callbackQuery(encryptValue) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonce = randomUUID().replace(/-/g, '').slice(0, 16)
  return {
    timestamp,
    nonce,
    msg_signature: signatureOf(inbound.token, timestamp, nonce, encryptValue),
  }
}

/** Report one check. */
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ' — ' + detail}`)
  if (!ok) process.exitCode = 1
}

async function health() {
  const response = await fetch(`http://127.0.0.1:${inbound.port}/health`)
  return response.json()
}

async function cryptoTest() {
  console.log(`bridge: ${BASE}  receiveId="${inbound.receiveId}"`)
  const before = await health()

  // 1. URL verification: GET echostr (echostr is itself encrypted).
  const echoMessage = 'echo-' + randomUUID()
  const echoEncrypted = encrypt(echoMessage, inbound.receiveId)
  const query = callbackQuery(echoEncrypted)
  const echoUrl = `${BASE}?msg_signature=${query.msg_signature}&timestamp=${query.timestamp}&nonce=${query.nonce}&echostr=${encodeURIComponent(echoEncrypted)}`
  const echoResponse = await fetch(echoUrl)
  const echoBody = await echoResponse.text()
  check('GET URL verification decrypts echostr', echoResponse.status === 200 && echoBody === echoMessage, `status=${echoResponse.status} body=${JSON.stringify(echoBody.slice(0, 60))}`)

  // 2. Encrypted smart-robot JSON callback.
  const message = {
    msgid: 'selftest-' + randomUUID(),
    aibotid: 'aibot-selftest',
    chatid: 'chat-selftest',
    chattype: 'group',
    from: { userid: 'user-selftest' },
    msgtype: 'text',
    text: { content: '@DSH 自检消息：请忽略' },
  }
  const encryptValue = encrypt(JSON.stringify(message), inbound.receiveId)
  const postQuery = callbackQuery(encryptValue)
  const postUrl = `${BASE}?msg_signature=${postQuery.msg_signature}&timestamp=${postQuery.timestamp}&nonce=${postQuery.nonce}`
  const postResponse = await fetch(postUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ encrypt: encryptValue }),
  })
  const postBody = await postResponse.text()
  let ackOk = true
  let ackDetail = 'empty ack'
  if (postBody.trim() !== '') {
    try {
      const envelope = JSON.parse(postBody)
      const plain = decrypt(envelope.encrypt)
      ackOk = envelope.nonce === postQuery.nonce && typeof envelope.msgsignature === 'string' && plain.includes('已收到')
      ackDetail = `ack=${plain.slice(0, 80)}`
    } catch (error) {
      ackOk = false
      ackDetail = 'ack parse failed: ' + error.message
    }
  }
  check('POST encrypted callback accepted', postResponse.status === 200, `status=${postResponse.status}`)
  check('Passive ack is encrypted when enabled', inbound.ackOnReceive !== true || ackOk, ackDetail)

  // 3. Plain /hook ingress.
  const hookResponse = await fetch(`http://127.0.0.1:${inbound.port}/hook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-wechat-secret': inbound.plainHookSecret },
    body: JSON.stringify({ sender: 'hook-selftest', text: '自检 hook 消息' }),
  })
  check('/hook accepts the configured secret', hookResponse.status === 200, `status=${hookResponse.status}`)

  const after = await health()
  check('Received counter increased', after.counters.received > before.counters.received, `${before.counters.received} -> ${after.counters.received}`)
  console.log('health:', JSON.stringify(after.counters))
}

async function forwardTest() {
  const capture = []
  const server = createServer((request, response) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      capture.push(Buffer.concat(chunks).toString('utf8'))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"errcode":0,"errmsg":"ok"}')
    })
  })
  await new Promise((resolvePromise) => server.listen(8899, '127.0.0.1', resolvePromise))
  console.log('response_url receiver listening on http://127.0.0.1:8899/cb')

  const message = {
    msgid: 'forward-' + randomUUID(),
    aibotid: 'aibot-selftest',
    chatid: 'chat-selftest',
    chattype: 'group',
    from: { userid: 'user-selftest' },
    msgtype: 'text',
    text: { content: '@DSH 只回复这四个字：收到测试' },
    response_url: 'http://127.0.0.1:8899/cb',
  }
  const encryptValue = encrypt(JSON.stringify(message), inbound.receiveId)
  const query = callbackQuery(encryptValue)
  const url = `${BASE}?msg_signature=${query.msg_signature}&timestamp=${query.timestamp}&nonce=${query.nonce}`
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ encrypt: encryptValue }),
  })
  console.log('callback status:', response.status)

  const deadline = Date.now() + 240000
  while (capture.length === 0 && Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000))
  }
  await new Promise((resolvePromise) => server.close(resolvePromise))
  if (capture.length === 0) {
    check('Forwarded answer reached response_url', false, 'no POST received within 240s')
    return
  }
  const captured = JSON.parse(capture[0])
  console.log('response_url payload:', JSON.stringify(captured))
  check('Forwarded answer reached response_url', typeof captured.text?.content === 'string' && captured.text.content.length > 0)
  check('Answer looks like the assistant reply', /收到测试|DSH/.test(captured.text.content), captured.text.content.slice(0, 120))
  console.log('health:', JSON.stringify(await health()))
}

const mode = process.argv[2] ?? 'crypto'
if (mode === 'crypto') await cryptoTest()
else if (mode === 'forward') await forwardTest()
else {
  console.error('unknown mode: ' + mode)
  process.exitCode = 2
}
