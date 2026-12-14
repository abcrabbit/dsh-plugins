/**
 * Mock Enterprise WeChat smart-robot long-connection server.
 *
 * Speaks enough of the documented protocol (path/101463) to verify the bridge's
 * WebSocket client end-to-end without a real bot:
 *   1. accept the WebSocket upgrade and answer `aibot_subscribe`
 *   2. push one `aibot_msg_callback` with a text message
 *   3. collect `aibot_respond_msg` frames and check the stream placeholder and
 *      the final answer both echo the callback `req_id`
 *
 * Run with the DSH Electron binary in Node mode:
 *   ELECTRON_RUN_AS_NODE=1 "<DeepSeek Harness.exe>" test/mock-wecom-ws.mjs
 */
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULT_PATH = join(HERE, 'mock-result.txt')
const PORT = Number(process.env.MOCK_WECOM_PORT ?? '9900')
const MODE = process.env.MOCK_MODE ?? 'forward'
const CALLBACK_REQ_ID = 'cb-' + randomUUID()
const EXPECTED = '收到测试'
/** no-forward mode expects the bridge to say forwarding is off. */
const NO_FORWARD_MARK = '自动转发'
/** heartbeat mode waits this long for the first ping frame. */
const HEARTBEAT_TIMEOUT_MS = 60000

/** Append one line to the result file and stdout. */
function report(line) {
  appendFileSync(RESULT_PATH, line + '\n', 'utf8')
  console.log(line)
}

/** Decode client-to-server frames (always masked). */
function decodeFrames(state, chunk, onFrame) {
  let buffer = Buffer.concat([state.buffer, chunk])
  for (;;) {
    if (buffer.length < 2) break
    const first = buffer[0]
    const second = buffer[1]
    const fin = (first & 0x80) !== 0
    const opcode = first & 0x0f
    const masked = (second & 0x80) !== 0
    let length = second & 0x7f
    let offset = 2
    if (length === 126) {
      if (buffer.length < 4) break
      length = buffer.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (buffer.length < 10) break
      length = Number(buffer.readBigUInt64BE(2))
      offset = 10
    }
    let mask = null
    if (masked) {
      if (buffer.length < offset + 4) break
      mask = buffer.subarray(offset, offset + 4)
      offset += 4
    }
    if (buffer.length < offset + length) break
    const payload = Buffer.from(buffer.subarray(offset, offset + length))
    if (mask !== null) {
      for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4]
    }
    buffer = buffer.subarray(offset + length)
    onFrame({ fin, opcode, payload })
  }
  state.buffer = buffer
}

/** Encode one unmasked server text frame. */
function encodeText(text) {
  const payload = Buffer.from(text, 'utf8')
  let header
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length])
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  return Buffer.concat([header, payload])
}

writeFileSync(RESULT_PATH, '', 'utf8')

const server = createServer((request, response) => {
  response.writeHead(404)
  response.end('not found')
})

server.on('upgrade', (request, socket) => {
  const key = request.headers['sec-websocket-key']
  if (typeof key !== 'string') {
    socket.destroy()
    return
  }
  const accept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n'
    + 'Upgrade: websocket\r\n'
    + 'Connection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  )

  const state = { buffer: Buffer.alloc(0), fragments: Buffer.alloc(0) }
  const seen = {
    subscribed: false,
    callbackSent: false,
    placeholder: false,
    final: false,
    finalText: '',
    respondFrameCount: 0,
    pings: 0,
    otherFrames: [],
  }
  let finished = false
  let timer = null

  const send = (payload) => {
    try {
      socket.write(encodeText(JSON.stringify(payload)))
    } catch {
      // The socket may already be closed.
    }
  }

  const finish = (ok, summary) => {
    if (finished) return
    finished = true
    if (timer !== null) clearTimeout(timer)
    report(`${ok ? 'PASS' : 'FAIL'}  长连接端到端 — ${summary}`)
    try {
      socket.write(Buffer.from([0x88, 0x00]))
      socket.end()
    } catch {
      // ignore
    }
    server.close(() => {
      process.exitCode = ok ? 0 : 1
    })
    // Hard stop in case the close handshake stalls.
    setTimeout(() => process.exit(ok ? 0 : 1), 1500)
  }

  const sendCallback = () => {
    if (seen.callbackSent) return
    seen.callbackSent = true
    report('INFO  收到订阅成功，推送 aibot_msg_callback')
    send({
      cmd: 'aibot_msg_callback',
      headers: { req_id: CALLBACK_REQ_ID },
      body: {
        msgid: 'mock-msg-' + randomUUID(),
        aibotid: 'mock-aibot',
        chatid: 'mock-chat',
        chattype: 'group',
        from: { userid: 'mock-user' },
        msgtype: 'text',
        text: { content: '@DSH 只回复这四个字：收到测试' },
      },
    })
  }

  const onMessage = (frame) => {
    let payload = frame.payload
    if (frame.opcode === 0x0) {
      state.fragments = Buffer.concat([state.fragments, payload])
      if (frame.fin) {
        payload = state.fragments
        state.fragments = Buffer.alloc(0)
      } else {
        return
      }
    } else if (frame.opcode === 0x1 || frame.opcode === 0x2) {
      if (!frame.fin) {
        state.fragments = Buffer.concat([state.fragments, payload])
        return
      }
      payload = Buffer.concat([state.fragments, payload])
      state.fragments = Buffer.alloc(0)
    } else if (frame.opcode === 0x8) {
      finish(false, '客户端主动关闭连接（未完成回复）')
      return
    } else if (frame.opcode === 0x9) {
      return
    } else {
      return
    }

    let message
    try {
      message = JSON.parse(payload.toString('utf8'))
    } catch {
      report('INFO  收到非 JSON 帧，忽略')
      return
    }
    const reqId = message.headers !== null && typeof message.headers === 'object' ? message.headers.req_id : undefined

    if (message.cmd === 'aibot_subscribe') {
      const botId = message.body !== null && typeof message.body === 'object' ? message.body.bot_id : undefined
      const secret = message.body !== null && typeof message.body === 'object' ? message.body.secret : undefined
      report(`INFO  aibot_subscribe bot_id=${String(botId)} secret=${secret === 'mock-secret' ? 'mock-secret(正确)' : String(secret)}`)
      seen.subscribed = true
      send({ headers: { req_id: reqId }, errcode: 0, errmsg: 'ok' })
      if (MODE === 'heartbeat') {
        report('INFO  订阅成功，等待心跳 ping（最长 60 秒）')
        timer = setTimeout(() => {
          finish(false, '60 秒内没有收到 ping 心跳帧')
        }, HEARTBEAT_TIMEOUT_MS)
        return
      }
      if (MODE === 'no-forward') {
        report('INFO  订阅成功，推送回调并期望「未开启自动转发」回复')
      }
      if (MODE === 'proactive') {
        report('INFO  订阅成功，推送回调以建立会话；等待 wechat_send 的 aibot_send_msg 主动推送')
        timer = setTimeout(() => {
          finish(false, '150 秒内没有收到 aibot_send_msg 主动推送')
        }, 150000)
      }
      setTimeout(sendCallback, 500)
      return
    }

    if (message.cmd === 'aibot_send_msg') {
      const body = message.body !== null && typeof message.body === 'object' ? message.body : {}
      const content = body.text !== null && typeof body.text === 'object' && typeof body.text.content === 'string' ? body.text.content : ''
      if (MODE === 'proactive') {
        const ok = body.chatid === 'mock-chat'
          && body.chat_type === 2
          && body.msgtype === 'text'
          && content.trim() !== ''
        finish(ok, `收到 aibot_send_msg 主动推送：chatid=${String(body.chatid)} chat_type=${String(body.chat_type)} content=${content.slice(0, 60)}`)
      } else {
        report(`INFO  收到主动推送 aibot_send_msg：${content.slice(0, 40)}`)
      }
      return
    }

    if (message.cmd === 'ping') {
      seen.pings += 1
      send({ headers: { req_id: reqId }, errcode: 0, errmsg: 'ok' })
      if (MODE === 'heartbeat') {
        finish(true, `收到心跳 ping（第 ${seen.pings} 次）并已回 pong 确认`)
        return
      }
      return
    }

    if (message.cmd === 'aibot_respond_msg') {
      seen.respondFrameCount += 1
      const body = message.body !== null && typeof message.body === 'object' ? message.body : {}
      const echoes = reqId === CALLBACK_REQ_ID
      if (MODE === 'proactive') {
        // In this mode the forwarded answer is irrelevant; only the proactive
        // push is verified.
        return
      }
      if (MODE === 'no-forward') {
        const isMarkdown = body.msgtype === 'markdown'
        const content = isMarkdown && body.markdown !== null && typeof body.markdown === 'object' && typeof body.markdown.content === 'string'
          ? body.markdown.content
          : ''
        if (isMarkdown && content.includes(NO_FORWARD_MARK)) {
          finish(true, `未开启自动转发时收到提示回复（req_id 回传=${echoes}）：${content.slice(0, 80)}`)
        } else {
          report(`INFO  收到回复但不是预期的未转发提示：msgtype=${String(body.msgtype)} content=${content.slice(0, 60)}`)
        }
        return
      }
      if (body.msgtype === 'stream' && body.stream !== null && typeof body.stream === 'object') {
        const stream = body.stream
        const content = typeof stream.content === 'string' ? stream.content : ''
        if (stream.finish === false) {
          seen.placeholder = true
          report(`INFO  收到流式占位帧（req_id 回传=${echoes}）：${content.slice(0, 40)}`)
        } else if (stream.finish === true) {
          seen.final = true
          seen.finalText = content
          report(`INFO  收到流式结束帧（req_id 回传=${echoes}）：${content.slice(0, 120)}`)
        }
      } else if (body.msgtype === 'markdown') {
        const content = body.markdown !== null && typeof body.markdown === 'object' && typeof body.markdown.content === 'string' ? body.markdown.content : ''
        seen.final = true
        seen.finalText = content
        report(`INFO  收到 markdown 回复帧（req_id 回传=${echoes}）：${content.slice(0, 120)}`)
      } else {
        report(`INFO  收到其他回复帧 msgtype=${String(body.msgtype)}`)
      }
      const checks = []
      if (!seen.placeholder) checks.push('缺少流式占位帧')
      if (!seen.final) checks.push('缺少最终回复帧')
      if (!echoes) checks.push('回复没有回传回调的 req_id')
      if (seen.final && !seen.finalText.includes(EXPECTED)) checks.push(`最终回复内容不含「${EXPECTED}」`)
      if (checks.length === 0) {
        finish(true, `订阅成功、占位帧与最终回复齐全（${seen.respondFrameCount} 个回复帧），内容：${seen.finalText.slice(0, 60)}`)
      } else {
        report('INFO  继续等待其他回复帧：' + checks.join('；'))
      }
      return
    }

    seen.otherFrames.push(String(message.cmd))
  }

  socket.on('data', (chunk) => {
    decodeFrames(state, chunk, onMessage)
  })
  socket.on('error', () => {
    finish(false, 'WebSocket 连接出错')
  })
  socket.on('close', () => {
    if (!finished) finish(false, '连接被关闭但回复未完成')
  })

  timer = setTimeout(() => {
    finish(false, `超时：placeholder=${seen.placeholder} final=${seen.final} 帧数=${seen.respondFrameCount}`)
  }, 240000)
})

server.listen(PORT, '127.0.0.1', () => {
  report(`INFO  mock 企业微信长连接服务已监听 ws://127.0.0.1:${PORT}`)
})
