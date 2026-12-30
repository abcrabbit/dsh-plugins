# 微信桥接（WeChat bridge）

把 DeepSeek Harness（DSH）接上企业微信：**出站**把内容推送到企业微信，**入站**接收微信消息 —— 可以让 DSH 自动处理微信里的提问并把回答发回微信。

- 插件包名：`dsh-plugin-wechat-bridge`
- 配置位置：DSH 设置（左下角齿轮）→「微信桥接」
- Agent 工具：`wechat_send`（发送）、`wechat_inbox`（读取收到的消息）

## 安装

**方式一（推荐）**：在 DSH 插件的「发现」页添加索引源

```
https://raw.githubusercontent.com/abcrabbit/dsh-plugin-index/main/index.json
```

然后搜索 `微信桥接` 或 `dsh-plugin-wechat-bridge` 安装。

**方式二（手动）**：下载本仓库（`git clone` 或页面 Download ZIP），在 DSH「设置 → 插件 → 添加插件 → 本地目录」中选择本目录。

- 兼容性：DSH 0.4.1 系列（在 `0.4.1-alpha.1` 上验证；插件声明 `engines.dsh: ^0.4.1-alpha.1`）。DSH 0.4.0 及更早版本请使用整包 v1.6.0
- 许可证：MIT

> 页面分五段：① 出站推送 → ② 入站接收 → ③ 运行状态 → ④ 收件箱 → ⑤ 最近事件。修改后点「保存配置」才生效；「保存并发送测试消息」会先保存草稿再发送。

---

## 1. 两种入站方式（推荐长连接）

企业微信「智能机器人」有两种 API 模式，**同一个机器人只能选一种**：

| | 长连接（WebSocket，推荐） | URL 回调 |
|---|---|---|
| 公网地址 | **不需要**，内网机器即可 | 需要公网 HTTPS（隧道/反代 + 备案域名） |
| 凭据 | **BotID + Secret** | Token + EncodingAESKey |
| 消息加密 | 明文 JSON（无需解密） | 加密 JSON（需验签解密） |
| 实时性 | 好（复用连接） | 一般（每次回调建连） |
| 稳定性要求 | 需要心跳（30 秒）与断线重连，单机器人仅允许一条连接 | 无状态 |

插件两种都支持，设置页「接收方式」里切换：

```
设置 → 微信桥接 → ② 入站接收
  ○ 长连接（推荐）   ← 选这个，然后填 BotID / Secret
  ○ URL 回调         ← 选这个，填 Token / EncodingAESKey / 公网回调地址
```

**出站推送**两条路：

1. 群机器人 Webhook（`wechat_send` 工具，文本/Markdown、@成员/@所有人）；
2. 长连接模式下的 `aibot_send_msg`：未配置 Webhook key 时，`wechat_send` 会自动把消息通过长连接发到**最近的微信会话**（该会话需先给机器人发过消息）。

---

## 2. 快速开始

### 2.1 长连接模式（推荐，无需公网）

机器人有两种创建方式，任选一种：

**A. 扫码创建（推荐，和 Hermes 的 scan-to-create 一样）**

1. DSH 设置 → 微信桥接 → ② 入站接收 → 接收方式选 **长连接**；
2. 点 **「用手机企业微信扫码创建机器人」**：会打开企业微信的扫码页（`work.weixin.qq.com/ai/qc/gen?...`）；
3. 用**手机企业微信**扫码并确认创建 —— 企业微信会自动创建智能机器人、授权并返回 **BotID + Secret**；
4. 插件检测到后**自动填入并保存**（页面显示「已获取 BotID 和 Secret 并保存」）；
5. 勾选 **启用回调监听** → 点「保存配置」，状态卡几秒内显示 **已连接**。

**B. 手动创建（扫码不可用时）**

1. 企业微信管理后台 →「应用管理」→「智能机器人」→ 创建机器人；
2. API 模式选择 **「使用长连接」**，保存后拿到 **BotID** 并点击获取 **Secret**（可见范围记得加上你自己）；
3. 回到设置页填 **BotID**、**Secret**（连接地址默认 `wss://openws.work.weixin.qq.com`，一般不用改）；
4. 勾选 **启用回调监听** → 点「保存配置」。

之后在企业微信里 **私聊机器人**，或在群里 **@机器人** 发一句话，微信里就会收到 DSH 的回答。可选：勾「自动转发到 DSH 会话」（默认已勾，需先启用监听）；关闭时机器人只回一句「已收到，请到 DSH 查看」。

### 2.2 群机器人推送（纯出站，可与上面并存）

1. 电脑版企业微信 → 目标群 → 右上角「群设置」→「群机器人」→「添加机器人」；
2. 复制 Webhook 地址里 `key=` 后面那串；
3. DSH 设置页 → ① 出站推送 → 填 **Webhook key** → 点「保存并发送测试消息」。

未填 key 时，若长连接已连接，消息走长连接；否则只写入插件日志（返回 `mode: "logged"`）。「默认 @ 手机号 / @所有人」只对 `wechat_send` 工具发送生效，自动回复不会 @ 人。

### 2.3 URL 回调模式（备选，需要公网）

1. 智能机器人 API 模式选「设置接收消息回调地址」；
2. 把 **Token**、**EncodingAESKey** 填到设置页；
3. 本插件默认监听 `http://127.0.0.1:8787/wecom`，用 cloudflared / frp / Caddy 之类把公网 HTTPS 转发到该端口；
4. 把公网地址填到设置页 **公网回调地址**，并填到企业微信后台的接收消息配置；
5. 勾 **启用回调监听** 保存。状态卡分别显示「企业微信后台要填的地址」和「本地地址」。

**CorpID / ReceiveID**：智能机器人留空（解密得到的 receiveid 是空串）；只有自建应用才填 CorpID。

---

## 3. 自动转发与回复

开启「自动转发到 DSH 会话」后，每条微信消息会：

1. 长连接模式：立刻推一条流式占位「已收到，DSH 正在处理…」；URL 回调模式：返回加密回执或空 200；
2. 按 `chatid`（群聊）或 `from.userid`（单聊）创建/复用 DSH 会话（默认 120 分钟内复用）；
3. 把消息作为用户提示送进会话，等本轮结束（最长 3 分钟）；
4. 取最后一条 assistant 文本，通过原通道发回微信（长连接用 `aibot_respond_msg` 流式收尾；回调模式优先 `response_url`，否则群机器人）。

提示词里会注明「直接回答，不要调用 wechat_send」，避免重复发送。

**风险提示**：这会发起模型请求并消耗 token；新会话按 profile 默认权限执行（请先确认自己的权限设置，例如是否允许改动工作区）。只建议在可信群里开启。

---

## 4. 限制（官方口径）

- 每个智能机器人**同一时间只能有一条长连接**，新连接会顶掉旧连接（插件收到 `disconnected_event` 后会停止重连，避免互踢）；
- 心跳建议 30 秒一次；断线后插件按 2s→60s 指数退避重连；
- 给某个会话发消息（回复 + 主动推送合计）限制 **30 条/分钟、1000 条/小时**；
- 收到的回调后 **24 小时内**可以回复；流式消息从首帧起 **10 分钟**内必须 `finish=true`；
- 长连接 Markdown 上限 20480 字节（插件按 18000 截断）；群机器人文本/Markdown 按 2048 字节截断并标记；
- 插件目前只处理**文本**消息回调；图片/语音/文件/模板卡片尚未接入（协议已具备，后续可加）。

---

## 5. Agent 工具

- `wechat_send({ text | markdown, atMobiles?, atAll? })` —— 优先群机器人 Webhook；未配置 key 且长连接在线时，发到最近会话；否则只写日志。返回 `mode: "sent" | "longlink" | "logged"`。
- `wechat_inbox({ limit? })` —— 读取最近收到的微信消息（最新在前），包含发送者、会话类型、内容、时间。

---

## 6. 数据与隐私

插件运行数据都在本目录 `data/` 下（**不随仓库分发**；公开仓库已通过 `.gitignore` 排除 `data/`，首次保存设置时会自动创建）：

| 文件 | 内容 |
|---|---|
| `data/config.json` | 插件设置，**含 BotID/Secret、Webhook key、Token、EncodingAESKey 等明文密钥**（仅本机） |
| `data/events.jsonl` | 最近事件（连接、收发、错误），最多 200 条在内存，文件追加 |
| `data/inbox.json` | 最近 200 条收到的消息（重启后恢复收件箱；不保存一次性 `response_url` 与会话回调凭据） |

- 长连接是**主动外连** `openws.work.weixin.qq.com`，不需要开放入站端口；
- URL 回调监听默认只绑定 `127.0.0.1`，改成 `0.0.0.0` 会暴露到局域网；
- 设置页路由（`/dsh-wechat/*`）与 DSH 页面同样要求已登录的同源浏览器请求。
- 仓库不包含 `data/`、`weixin-login-qr.html` 等本机文件；`data/weixin-login.json` 只在开发脚本扫码登录时生成。

---

## 7. 自检

自检脚本位于源码仓库的 `test/` 目录（不随 npm 包发布；从 GitHub/Gitee 仓库或整包 zip 获取）；除 `ws-probe.mjs real` 需要本机真实 BotID/Secret 外，其余不需要真实企业微信账号：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$exe = "<DSH 安装目录>\DeepSeek Harness.exe"   # 例如 %LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe
$dir = "<本插件目录>"                          # 本仓库的根目录

# A. 长连接协议：本地起一个 mock 企业微信服务端，测试订阅/回调/流式回复/主动推送
$env:MOCK_MODE = 'forward'     # 订阅 + 回调 + 流式占位/收尾
& $exe "$dir\test\mock-wecom-ws.mjs"
$env:MOCK_MODE = 'heartbeat'   # 30 秒 ping 心跳
& $exe "$dir\test\mock-wecom-ws.mjs"
$env:MOCK_MODE = 'no-forward'  # 未开启自动转发时的提示回复
& $exe "$dir\test\mock-wecom-ws.mjs"
$env:MOCK_MODE = 'proactive'   # wechat_send → aibot_send_msg 主动推送
& $exe "$dir\test\mock-wecom-ws.mjs"
Remove-Item Env:MOCK_MODE

# B. 扫码创建接口（只开一个会话并查询一次状态，不会真的创建机器人）
& $exe "$dir\test\qr-probe.mjs"

# C. 长连接连通性：用插件自己的 WebSocket 客户端直连企业微信并验证订阅
& $exe "$dir\test\ws-probe.mjs" real     # 读取本机 data/config.json 里的 BotID/Secret（需先配置）
& $exe "$dir\test\ws-probe.mjs" dummy    # 预期返回 errcode 853000（invalid bot_id or secret）
& $exe "$dir\test\ws-diag.mjs"           # 对比运行时内置 WebSocket 的行为（当前运行时为已知缺陷）

# D. URL 回调协议：验签、解密、加密回执、明文 /hook
& $exe "$dir\test\selftest.mjs" crypto
& $exe "$dir\test\selftest.mjs" forward
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

自检覆盖范围：长连接订阅、消息回调、流式占位与收尾（`req_id` 正确回传）、30 秒心跳、未转发提示、`aibot_send_msg` 主动推送、URL 回调全套加密协议，以及「微信消息 → DSH 会话 → 回答回微信」端到端闭环。

---

## 8. 个人微信 iLink 通道（实验性，可选）

除企业微信外，插件还内置了一条**实验性**的个人微信 iLink 通道（`ilink.js`），默认关闭，设置页暂无入口，只通过配置与路由启用：

- 配置字段（保存在本机 `data/config.json`）：`inbound.weixin.enabled`（设为 `true` 开启）、`inbound.weixin.botToken`（形如 `<botid>@im.bot:<secret>`）、`inbound.weixin.baseUrl`（默认 `https://ilinkai.weixin.qq.com`）。
- 登录路由（需要已登录的 DSH 同源请求）：`POST /dsh-wechat/weixin/login` 开始扫码登录并返回 `qrUrl`，`GET` 查询状态，`POST /dsh-wechat/weixin/logout` 清除已保存的 token；登录成功后 token 自动写入配置。
- 开发脚本 `test/ilink-login-qr.mjs` 也可以生成临时登录页 `weixin-login-qr.html`（**不入库**）并轮询扫码结果。
- 该通道依赖微信 iLink 的灰度接口，**不是**企业微信官方公开协议，随时可能变化或失效；只使用企业微信时无需关心。

企业微信侧协议细节与来源见 `docs/wecom-api-reference.md`。

## 9. 实现要点（给维护者）

- 长连接：`wss://openws.work.weixin.qq.com` → `aibot_subscribe {bot_id, secret}` → 收 `aibot_msg_callback` / `aibot_event_callback` → 回 `aibot_respond_msg`（流式 `stream.id` + `finish`，`headers.req_id` 透传回调的 req_id）→ 30 秒 `ping`。
- 主动推送：`aibot_send_msg {chatid, chat_type(1单聊/2群聊), msgtype, markdown|text}`，会话需先有用户消息。
- **WebSocket 客户端是本插件自己实现的**（`ws-client.js`，基于 `node:https` 的 upgrade + RFC6455 帧编解码）：DSH 当前使用的 Electron 44 / Node 24（截至 2026-12；undici 7）内置 `WebSocket` **无法完成任何 WebSocket 握手**——连公共 echo 服务都会在 `processResponse` 处抛 `TypeError` 并以 1006 关闭，企业微信长连接因此一直「重连中」。自实现客户端可完成长连接订阅（可用 `test/ws-probe.mjs` 复现）。
- URL 回调：`sha1(sort([Token, timestamp, nonce, echostr|encrypt]).join(''))`；AES-256-CBC，`AESKey = base64(EncodingAESKey + '=')`，`IV = AESKey[0..16]`，PKCS#7，明文 `random(16) + msg_len(4, BE) + msg + receiveid`；智能机器人 receiveid 为空串。
- 扫码创建：`GET work.weixin.qq.com/ai/qc/generate` → `scode/auth_url`；轮询 `query_result` 直到 `status=success` 取 `bot_info.botid/secret`（见 `wecom-qr.js`）。
- 协议细节与来源见 `docs/wecom-api-reference.md`。
