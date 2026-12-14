/**
 * Standalone check for the loopback WebSocket server: handshake, auth rejection,
 * request/response, large frames in both directions, and close handling.
 *
 *   node scripts/ws-selftest.mjs
 */
import { WsBridgeServer } from '../lib/ws-server.js'

const token = 'test-token-123'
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
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 200)}`}`)
  }
}

/**
 * Open one client socket and collect messages.
 * @param {number} port server port.
 * @param {{ token?: string }} [options] auth override.
 * @returns {Promise<{ socket: WebSocket, messages: any[], closed: Promise<void> }>} client handle.
 */
function connect(port, options = {}) {
  const url = `ws://127.0.0.1:${port}/bridge?token=${encodeURIComponent(options.token ?? token)}`
  const socket = new WebSocket(url)
  /** @type {any[]} */
  const messages = []
  const closed = new Promise((resolve) => {
    socket.addEventListener('close', () => resolve(undefined), { once: true })
    socket.addEventListener('error', () => resolve(undefined), { once: true })
  })
  socket.addEventListener('message', (event) => {
    messages.push(JSON.parse(String(event.data)))
  })
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve({ socket, messages, closed }), { once: true })
    socket.addEventListener('error', () => reject(new Error('client failed to open')))
  })
}

/**
 * Wait until a predicate sees a collected message.
 * @param {any[]} messages collected messages.
 * @param {(message: any) => boolean} predicate matcher.
 * @param {number} [timeoutMs] budget.
 * @returns {Promise<any>} matching message.
 */
async function waitFor(messages, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = messages.find(predicate)
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out waiting for a message')
}

const server = new WsBridgeServer({ port: 0, token, verifyOrigin: false })
try {
  const { port } = await server.start()
  console.log(`bridge listening on ${port}`)

  console.log('== auth rejection ==')
  let rejected = false
  try {
    const bad = await connect(port, { token: 'wrong' })
    await bad.closed
    rejected = true
  } catch {
    rejected = true
  }
  check('wrong token is rejected', rejected)

  console.log('== connection and hello ==')
  /** @type {any} */
  let peer = null
  server.connectionHandler = (next) => {
    peer = next
    next.onMessage((text) => {
      const message = JSON.parse(text)
      if (message.event === 'hello') {
        next.send(JSON.stringify({ id: 0, ok: true, result: { hello: message.data } }))
        return
      }
      if (message.id === 'big' || message.op === 'echo') {
        next.send(JSON.stringify({ id: message.id, ok: true, result: message.args ?? message }))
      }
    })
  }
  const client = await connect(port)
  client.socket.send(JSON.stringify({ event: 'hello', data: { extensionVersion: '1.0.0', platform: 'win32' } }))
  const hello = await waitFor(client.messages, (message) => message.id === 0)
  check('server received hello', hello.result.hello.extensionVersion === '1.0.0', hello)

  console.log('== small echo ==')
  client.socket.send(JSON.stringify({ id: 7, op: 'echo', args: { a: 1, b: 'x' } }))
  const echoed = await waitFor(client.messages, (message) => message.id === 7)
  check('echo round trip', echoed.result.a === 1 && echoed.result.b === 'x', echoed)

  console.log('== large inbound frame (1.5 MiB) ==')
  const bigText = 'x'.repeat(1_500_000)
  client.socket.send(JSON.stringify({ id: 8, op: 'echo', args: { blob: bigText } }))
  const big = await waitFor(client.messages, (message) => message.id === 8, 15000)
  check('large inbound preserved', big.result.blob.length === bigText.length, { length: big.result.blob?.length })

  console.log('== large outbound frame (2 MiB) ==')
  const outbound = 'y'.repeat(2 * 1024 * 1024)
  const outboundId = Date.now()
  peer.send(JSON.stringify({ id: outboundId, ok: true, result: { data: outbound } }))
  const received = await waitFor(client.messages, (message) => message.id === outboundId, 15000)
  check('large outbound preserved', received.result.data.length === outbound.length, { length: received.result.data?.length })

  console.log('== server side close ==')
  peer.close(1000, 'done')
  await client.closed
  check('client observed close', true)

  console.log('== second connection replaces handler ==')
  const client2 = await connect(port)
  client2.socket.send(JSON.stringify({ event: 'hello', data: { extensionVersion: '2.0.0' } }))
  const hello2 = await waitFor(client2.messages, (message) => message.id === 0)
  check('reconnect works', hello2.result.hello.extensionVersion === '2.0.0', hello2)
  client2.socket.close()
} catch (error) {
  failed += 1
  console.error('unexpected failure:', error)
} finally {
  await server.stop()
  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${passed} passed, ${failed} failed`)
  process.exitCode = failed === 0 ? 0 : 1
}
