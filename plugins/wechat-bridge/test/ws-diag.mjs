/**
 * Diagnose the runtime's global WebSocket implementation.
 * Tries a public echo endpoint and the WeCom long-connection endpoint, printing
 * the error event's message/cause, which the minimal probes hide.
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/ws-diag.mjs
 */
const targets = [
  'wss://echo.websocket.events',
  'wss://openws.work.weixin.qq.com',
]

console.log('node=' + process.versions.node + ' undici=' + (process.versions.undici ?? 'n/a') + ' electron=' + (process.versions.electron ?? 'n/a'))

for (const url of targets) {
  console.log('\n=== ' + url + ' ===')
  await new Promise((resolve) => {
    const started = Date.now()
    let settled = false
    const finish = (why) => {
      if (settled) return
      settled = true
      console.log(`${why} +${Date.now() - started}ms`)
      try { ws.close() } catch {}
      setTimeout(resolve, 100)
    }
    let ws
    try {
      ws = new WebSocket(url)
    } catch (error) {
      console.log('CONSTRUCT ERROR: ' + (error instanceof Error ? error.stack : String(error)))
      resolve()
      return
    }
    ws.addEventListener('open', () => {
      console.log(`OPEN +${Date.now() - started}ms`)
      if (url.includes('echo')) ws.send('hello')
    })
    ws.addEventListener('message', (event) => {
      console.log('RECV ' + String(event.data).slice(0, 200))
      finish('DONE')
    })
    ws.addEventListener('error', (event) => {
      const message = event !== null && typeof event === 'object' && 'message' in event ? String(event.message) : '(no message)'
      const cause = event !== null && typeof event === 'object' && 'error' in event ? event.error : undefined
      const causeText = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause ?? '')
      console.log('ERROR event.message=' + JSON.stringify(message))
      console.log('ERROR cause=' + JSON.stringify(causeText).slice(0, 800))
      finish('ERROR')
    })
    ws.addEventListener('close', (event) => {
      console.log(`CLOSE code=${event.code} reason=${JSON.stringify(event.reason)} wasClean=${event.wasClean}`)
      finish('CLOSED')
    })
    setTimeout(() => {
      if (!settled) {
        console.log('TIMEOUT 12s')
        try { ws.close() } catch {}
        settled = true
        resolve()
      }
    }, 12000)
  })
}
