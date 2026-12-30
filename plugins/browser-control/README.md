# 浏览器控制 · Browser control

让 DSH 里的 Agent 直接操作**你真实在用的浏览器**：打开网页、读取页面（含跨域 iframe）、点按钮、填表单、滚动、执行 JS、截图、管理标签页。

一个 Host 插件 + 一个 MV3 Chrome 扩展 + 本机回环 WebSocket 桥，零 npm 依赖。这正是灵犀浏览器助手 / 腾讯 WorkBuddy 的形态：**扩展装在你的日常 Chrome 里，Agent 只驱动你允许的那个标签页**，登录态、Cookie、指纹全部保留。

## 两种模式

| 模式 | 控制对象 | 需要扩展 | 适用 |
| --- | --- | --- | --- |
| `mode: "extension"`（默认） | 你日常 Chrome 的标签页 | 是 | 长流程、大站点、已登录会话、跨域 iframe |
| `mode: "cdp"` | 插件另起的独立 profile Chromium | 否 | 无法装扩展的机器、纯自动化 |

独立 profile 模式会被不少大站点按"新环境/无历史/无登录"过滤，也不具备真实登录态；所以本插件默认走扩展模式，`cdp` 只作备选。

## 架构

```text
DSH Host 插件 (Node)
  ├─ browser 工具：动作 → 目标标签页/帧
├─ ExtensionBridge：127.0.0.1:9334/bridge（token 走 Sec-WebSocket-Protocol，不放在实际连接的 URL 里）
  │     ├─ 控制指令：tabs / tab.claim / frames.list / frame.exec / cdp.send
  │     └─ 事件：hello、tab.updated、takeover（用户点停止）、cdp 对话框
  └─ 扩展与桥只在本机通信（Agent 读到的页面快照仍会发给你选择的模型）
        ▲ WebSocket（Origin 必须是 chrome-extension://，token 校验）
        │
Chrome 扩展（MV3，service worker）
  ├─ chrome.tabs      标签页枚举/激活/新建/关闭
  ├─ chrome.scripting 注入每个帧（含跨域 iframe）：快照、定位、点击、输入、滚动、求值
  ├─ chrome.debugger  受控标签页 CDP：真实鼠标/键盘、导航历史、整页截图、JS 对话框
  └─ 页面右下角控制条："DSH 正在控制此页面" + "停止"
```

要点：

- **跨域 iframe**：用 `chrome.scripting.executeScript({allFrames:true})` 在**每一帧**里跑快照和行为函数，ref 带帧前缀（`f3:e2`），点击/输入按帧路由；这就是 CDP-only 方案难做的部分。
- **真实输入**：顶层帧的点击/按键走 `chrome.debugger` 的 `Input.dispatchMouseEvent/KeyEvent`；iframe 内用注入的 DOM 事件序列。
- **登录态**：完全复用你浏览器现状，不新开 profile、不复制 Cookie。
- **可见可控**：受控标签页会出现控制条；用户点「停止」→ 扩展释放调试器并通知插件，Agent 下一次操作会停下来询问，直到 `action=start` 重新接管。
- **导航后控制条自动重注入**（`tabs.onUpdated` complete）。
- 若该标签页已打开 DevTools（调试器被占用），插件自动退化为脚本输入 + `tabs.captureVisibleTab` 截图，并在 `status` 里说明。

## 安装

**方式一（推荐）**：在 DSH 插件的「发现」页添加索引源

```
https://raw.githubusercontent.com/abcrabbit/dsh-plugin-index/main/index.json
```

然后搜索 `浏览器控制` 或 `dsh-plugin-browser-control` 安装。

**方式二（手动）**：下载本仓库（`git clone` 或页面 Download ZIP），在 DSH「设置 → 插件 → 添加插件 → 本地目录」中选择本目录。

- 兼容性：DSH 0.4.1 系列（在 `0.4.1-alpha.1` 上验证；插件声明 `engines.dsh: ^0.4.1-alpha.1`）；需要 Chrome / Edge ≥ 116。DSH 0.4.0 及更早版本请使用整包 v1.6.0
- 许可证：MIT

装好插件后，再完成下面一次性的 Chrome 扩展加载：

### 加载 Chrome 扩展（一次性）

1. 让 Agent 执行 `browser` 的 `setup` 动作（也可以直接看本 README）：

   ```text
   browser { action: "setup" }
   ```

它会：启动本地桥、生成/读取随机 token、把配对地址写入 `extension/bridge-config.json`、在文件管理器中打开扩展目录。桥运行期间 Host 还会每 15 秒刷新该文件里的 `online/heartbeatAt`；扩展只在心跳新鲜时才发起 WebSocket 连接，所以 DSH 关闭或重启期间不会在 `chrome://extensions` 留下 `ERR_CONNECTION_REFUSED` 错误记录。
   > 仓库**不包含** `extension/bridge-config.json`（它含本机桥 token，由 `setup` 现场生成；已在 `.gitignore` 中排除），请不要把它提交到公开仓库。

2. 在 Chrome 打开 `chrome://extensions`，右上角开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选择 `setup` 给出的目录（即本插件的 `extension/`）。
4. 回到 DSH 执行 `browser { action: "status" }`，看到 `Extension: v1.0.1 ...` 即配对成功。

配对是**自动**的：扩展读取同目录下 `bridge-config.json` 的地址（也可在扩展的「选项」页手动填 WebSocket 地址覆盖）。不需要复制 token。配置里的 `token` 只出现在本地文件与 `Sec-WebSocket-Protocol` 请求头中，扩展连接前会把它从 URL 剥离；因此即使握手失败，错误日志里也不会出现 token。

> Chrome 137+ 起命令行参数 `--load-extension` 被禁用，但**手动「加载已解压的扩展程序」不受影响**。扩展要求 Chrome/Edge ≥ 116。扩展页面本身可随时从 `chrome://extensions` 移除，移除后 Agent 立即失去控制能力。

## 使用

```text
browser { action: "open", url: "https://mail.example.com" }
browser { action: "snapshot" }                    → 元素列表 + e1/e2… 与 f3:e2 形式的 ref
browser { action: "click", ref: "e7" }
browser { action: "type", ref: "e9", text: "搜索词", submit: true }
browser { action: "click", ref: "f3:e2" }          → 点跨域 iframe 里的按钮
browser { action: "screenshot", fullPage: true }
browser { action: "tabs" } / { action: "switch_tab", index: 2 }
browser { action: "close" }                       → 释放控制（不关浏览器）
```

快照示例：

```text
Page: 收件箱 - mail.example.com
URL: https://mail.example.com/#inbox
Viewport: 1426x866, scroll 0/2400, readyState complete
iframes: 1 (their elements are listed below as f<frameId>:eN refs)
Interactive elements (7 of 9):
- e1 button "写邮件"
- e2 textbox "搜索邮件" = ""
- f3:e1 button "允许通知"
[frame f3] https://consent.example.com/embed
- f3:e1 button "允许通知"
```

### 动作

| action | 说明 | 主要参数 |
| --- | --- | --- |
| `status` | 桥/扩展/受控标签页/打开标签页 | — |
| `setup` | 安装指引 + 写配对配置 + 打开扩展目录 | — |
| `start` | 连接扩展并接管当前标签页；清除用户「停止」状态 | — |
| `open` | 受控标签页导航并等待加载 | `url` |
| `snapshot` | 读取页面（全部帧） | `mode`=`elements`/`text`/`both`、`maxChars` |
| `click` | 点击 | `ref` 或 `selector`、`frame` |
| `type` | 输入 / 下拉选择 / 勾选 | `ref`/`selector`、`text`、`clear`、`submit`、`frame` |
| `press` | 按键 | `key`、`frame` |
| `scroll` | 合成滚动手势 | `direction`、`amount`、`frame` |
| `eval` | 执行 JS（顶层帧走 CDP，iframe 走注入求值） | `expression`、`frame` |
| `screenshot` | 保存 PNG | `fullPage` |
| `wait` | 等待文字/选择器（所有帧）或固定时长 | `text`/`selector`/`ms`/`timeoutMs` |
| `tabs` / `new_tab` / `switch_tab` / `close_tab` | 标签页 | `url`、`index` |
| `back` / `forward` / `reload` | 历史与刷新 | — |
| `close` | 释放控制（浏览器继续运行） | — |

## 配置

默认零配置。需要改端口、固定浏览器、关闭自动拉起等，在 profile 的 `cordis.patch.yml` 给该行加 `config`：

```yaml
- browser-control:
    config:
      mode: extension            # extension（默认）| cdp
      bridgePort: 9334           # 回环桥端口
      launchBrowser: true        # 扩展未连接时尝试拉起默认浏览器
      connectWaitMs: 30000
      navigationTimeoutMs: 30000
      settleMs: 350
      maxSnapshotElements: 200
      screenshotDir: ''          # 默认写到会话工作目录/browser-screenshots
```

`mode: cdp` 时沿用独立 profile 的配置：`port`(调试端口)、`executablePath`、`headless`、`profileDir`、`windowSize` 等，详见下方「CDP 模式」。

token 只存在 `<DSH_HOME>/browser-control/bridge.json` 与配对文件 `extension/bridge-config.json`；桥只监听 `127.0.0.1`，并校验 `Origin: chrome-extension://…` 与 token（兼容旧版的 `?token=` 查询参数，新扩展用 `Sec-WebSocket-Protocol` 发送，实际连接的 URL 不带 token）。

## 安全与边界

- 扩展申请了 `tabs`、`scripting`、`debugger`、`webNavigation`、`storage`、`alarms` 与 `<all_urls>` 站点权限。`debugger` 会在受控标签页顶部显示 Chrome 自带的"正在调试此浏览器"提示条，无法隐藏（这正是灵犀/WorkBuddy 同款提示）。
- Agent 只操作**被接管的那一个标签页**；`switch_tab` 换标签会显式接管并显示控制条。用户点「停止」即释放。
- 桥没有对外网络能力，页面内容不会上传；但 Agent 会把快照文字发给模型——**页面内容视为不可信输入**，涉及付费、发布、删除、改账号的操作先确认。
- 不支持：`chrome://`、应用商店等受保护页面；系统文件选择框；密码/权限等浏览器原生弹窗（`debugger` 能自动以"取消"关闭 `alert/confirm/prompt` 并告知模型）；PDF 内部。
- iframe 内的 `Enter` 是合成键盘事件，不触发浏览器默认表单提交；登录/搜索请点提交按钮，或对顶层帧用 `submit: true`。
- 受控页面的 `Ctrl`/`Cmd` 组合键不支持（用 `eval`）；多窗口下只接管一个标签页。
- 同一标签页被 DevTools 占用时自动退化（脚本输入 + 可见区截图），并在 `status` 提示。
- 真实鼠标键盘输入和截图前会把受控窗口提到前台：Chrome 会丢弃隐藏/被遮挡窗口的 CDP 输入，也不产生可截取的帧。这会短暂抢占你最前面的窗口；窗口仍不可见时自动退回脚本输入。
- 点击若触发导航，工具会等新页面加载完成后再返回，不会给出"点了但页面没变"的旧状态。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `Extension not connected` | 先 `action=setup`；确认 Chrome 已打开、扩展在 `chrome://extensions` 处于启用状态；确认没有别的程序占用 9334 端口（`status` 会报 `bridge port` 错误），必要时改 `bridgePort` 后重新 `setup`。 |
| 扩展徽标 `SET` | 扩展没读到配对配置：重新执行 `action=setup`（会重写 `extension/bridge-config.json`），然后在 `chrome://extensions` 点该扩展的「重新加载」。 |
| 扩展徽标 `OFF` | DSH 没在运行或桥心跳已过期（正常状态）：扩展在本地每 3 秒检查一次配置，DSH 启动/重启后会自动连上，不需要重载扩展；期间不会发起失败的 WebSocket 连接。 |
| 扩展徽标 `ERR` | 桥在运行但连接失败（如端口冲突/401/协议不符）：执行 `action=status` 查看桥状态；必要时重新 `action=setup` 后重载扩展。 |
| `chrome://extensions` 的「错误」里有一条旧的 `WebSocket connection to 'ws://127.0.0.1:9334/bridge?token=…' failed: net::ERR_CONNECTION_REFUSED` | 扩展 1.0.0 在 DSH 未运行时重试连接留下的历史记录（当时 token 还在 URL 里）。扩展 **1.0.1** 起改用配置心跳 + 子协议 token，不再产生该错误；升级后在扩展的「错误」页点「全部清除」即可（旧记录不会自行消失）。 |
| `debugger busy` / 截图退回可见区 | 关掉该标签页的 DevTools 后重试。 |
| 页面元素点不到 | 先 `snapshot` 拿最新 ref；被遮挡的弹层可用 `click` + `wait`；特别顽固的用 `eval`。 |

## 开发与测试

```powershell
node scripts\ws-selftest.mjs     # 回环 WebSocket 桥：鉴权/大帧/双向/重连（7 断言）
node scripts\ext-e2e.mjs         # 扩展模式端到端：真 Chrome + 扩展 + 跨域 iframe（47 断言）
node scripts\bridge-gate-test.mjs  # 心跳门控：offline 配置不发起 WebSocket；改 online 后免重载自动连上（7 断言）
node scripts\selftest.mjs        # CDP 模式：自带 profile 的 Chrome（39 断言）
```

`ext-e2e.mjs` 会用本机 Chrome 起一个临时 profile，通过 CDP `Extensions.loadUnpacked` 加载 `extension/`（Chrome 137+ 已禁用 `--load-extension` 启动参数；用户手动加载不受影响），跑完自动清理。
> `ext-e2e.mjs` 会临时写入 `extension/bridge-config.json`（假 token）并在结束时恢复原文件；如中途强行终止，重新执行 `browser { action: "setup" }` 即可重新生成配对配置。

## CDP 模式（`mode: cdp`）

不装扩展时使用：插件用 `--remote-debugging-port` 启动一个带独立持久 profile 的 Chromium，直接用 CDP 驱动（单击/滚动/截图/历史逻辑与扩展模式同源）。代价是：不是你的登录态、部分站点会按新环境过滤、跨域 iframe 内的元素不可达。

```yaml
- browser-control:
    config:
      mode: cdp
      port: 9333
      executablePath: 'C:\Program Files\Google\Chrome\Application\chrome.exe'
      headless: false
      launch: true
```

## 与灵犀 / WorkBuddy 的对应关系

| 能力 | 灵犀 | WorkBuddy | 本插件 |
| --- | --- | --- | --- |
| 装在浏览器里的扩展 | ✔ | ✔ | ✔ |
| 驱动日常浏览器 + 登录态 | ✔ | ✔ | ✔ |
| 桌面端 ↔ 扩展传输 | native-host + HTTP | Native Messaging | 回环 WebSocket + token |
| 只动用户允许的标签页 | 遮罩 + 停止/接管 | 显式打开/共享的 tab | 接管式 + 控制条「停止」 |
| 跨域 iframe | ✔（逐帧 CDP） | ✔（DOM 快照 + 坐标） | ✔（逐帧注入 + `fN:eM` ref） |
| 真实输入 | `chrome.debugger` | DOM/坐标 CUA | 顶层帧 `chrome.debugger`，iframe 注入事件 |
