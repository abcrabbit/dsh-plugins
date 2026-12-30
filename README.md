# DSH 插件分享包

给 **DeepSeek Harness（DSH）桌面版** 用的 10 个小插件。不用懂代码，下载、解压、点几下就能装。当前版本适配 **DSH 0.4.1-alpha.1**（插件声明 `engines.dsh: ^0.4.1-alpha.1`；DSH 0.4.0 及更早版本请用 v1.6.0）。

## 下载

| 平台 | 发行版（推荐，直接下 zip） | 源码 |
|---|---|---|
| **GitHub** | [DSH-plugins-v1.6.1.zip](https://github.com/abcrabbit/dsh-plugins/releases/download/v1.6.1/DSH-plugins-v1.6.1.zip) | [仓库](https://github.com/abcrabbit/dsh-plugins) |
| **Gitee** | [DSH插件包-v1.6.1.zip](https://gitee.com/bcrabbit/dsh-plugins/releases/download/v1.6.1/DSH%E6%8F%92%E4%BB%B6%E5%8C%85-v1.6.1.zip) | [仓库](https://gitee.com/bcrabbit/dsh-plugins) |

也可以用页面上的 **Code → Download ZIP** 拿源码包，效果一样。

解压后应该看到 `plugins`、`setup`、`安装说明.md`。

## 安装（3 分钟）

1. 解压到固定位置，比如 `D:\DSH-插件`
2. 打开 DSH → **设置 → 插件 → 添加插件 → 本地目录**
3. 逐个选 `plugins\` 里的文件夹
4. 三个插件有额外一步（见下）；`preview-popout` 必须先跑 `setup\build-native.ps1`
5. 重启 DSH

需要额外配置的插件：

- **浏览器控制**（`browser-control`）：装好后在 DSH 里让 Agent 执行 `browser { action: "setup" }`，按提示在 Chrome 的 `chrome://extensions` 里「加载已解压的扩展程序」，选择它给出的 `extension` 目录。需要 Chrome/Edge ≥ 116。
- **微信桥接**（`wechat-bridge`）：打开 **设置 → 微信桥接**，按页面提示填写企业微信智能机器人（BotID + Secret）或群机器人 Webhook；想用个人微信 iLink 通道（实验性）可看插件 README。
- **预览独立窗口**（`preview-popout`）：右键 `setup\build-native.ps1` → 使用 PowerShell 运行，然后再装它。

详细说明见 [安装说明.md](安装说明.md)。

## 插件列表

| 插件 | 作用 | Windows | macOS |
|---|---|---|---|
| `screenshot-insert` | 截屏标注插入：输入框截图标注，确认后插入 | ✅ | ✅（需屏幕录制权限） |
| `prompt-enhance` | 提示词增强 | ✅ | ✅ |
| `deliverable-hover-menu` | 交付物悬浮菜单 | ✅ | ✅ |
| `deliverable-link-route` | 交付物链接操作（宿主端） | ✅ | ✅ |
| `session-delete-v3` | 会话删除队列 | ✅ | ✅ |
| `deepseek-usage` | 余额与用量：Token 消耗 + 多平台余额 | ✅ | ✅ |
| `preview-popout` | 预览独立窗口：标签拖出独立窗口 | ✅ | ❌ 原生壳是 Windows exe |
| `token-usage-display` | 会话费用：输入框下方显示本会话估算费用，点开看各模型明细 | ✅ | ✅ |
| `browser-control` | 浏览器控制：用 Chrome 扩展驱动你真实在用的浏览器 | ✅ | ✅ |
| `wechat-bridge` | 微信桥接：企业微信机器人收发消息（另含实验性个人微信通道） | ✅ | ✅ |

## 单个插件的 Release 页

每个插件仓库也有自己的 Release 页（标签 = `v<版本>`），可直接下载单插件 zip（`dsh-plugin-<名>-v<版本>.zip`，解压后选对应插件文件夹安装）：

| 插件 | 版本 | GitHub Release | Gitee Release |
|---|---|---|---|
| `screenshot-insert` | 1.3.6 | [v1.3.6](https://github.com/abcrabbit/dsh-plugin-screenshot-insert/releases/tag/v1.3.6) | [v1.3.6](https://gitee.com/bcrabbit/dsh-plugin-screenshot-insert/releases/tag/v1.3.6) |
| `prompt-enhance` | 1.0.5 | [v1.0.5](https://github.com/abcrabbit/dsh-plugin-prompt-enhance/releases/tag/v1.0.5) | [v1.0.5](https://gitee.com/bcrabbit/dsh-plugin-prompt-enhance/releases/tag/v1.0.5) |
| `deliverable-hover-menu` | 1.0.7 | [v1.0.7](https://github.com/abcrabbit/dsh-plugin-deliverable-menu/releases/tag/v1.0.7) | [v1.0.7](https://gitee.com/bcrabbit/dsh-plugin-deliverable-menu/releases/tag/v1.0.7) |
| `deliverable-link-route` | 1.0.4 | [v1.0.4](https://github.com/abcrabbit/dsh-plugin-deliverable-link-route/releases/tag/v1.0.4) | [v1.0.4](https://gitee.com/bcrabbit/dsh-plugin-deliverable-link-route/releases/tag/v1.0.4) |
| `session-delete-v3` | 3.0.6 | [v3.0.6](https://github.com/abcrabbit/dsh-plugin-session-delete-v3/releases/tag/v3.0.6) | [v3.0.6](https://gitee.com/bcrabbit/dsh-plugin-session-delete-v3/releases/tag/v3.0.6) |
| `deepseek-usage` | 1.5.3 | [v1.5.3](https://github.com/abcrabbit/dsh-plugin-deepseek-usage/releases/tag/v1.5.3) | [v1.5.3](https://gitee.com/bcrabbit/dsh-plugin-deepseek-usage/releases/tag/v1.5.3) |
| `preview-popout` | 1.0.8 | [v1.0.8](https://github.com/abcrabbit/dsh-plugin-preview-popout/releases/tag/v1.0.8) | [v1.0.8](https://gitee.com/bcrabbit/dsh-plugin-preview-popout/releases/tag/v1.0.8) |
| `token-usage-display` | 1.2.2 | [v1.2.2](https://github.com/abcrabbit/dsh-plugin-token-usage-display/releases/tag/v1.2.2) | [v1.2.2](https://gitee.com/bcrabbit/dsh-plugin-token-usage-display/releases/tag/v1.2.2) |
| `browser-control` | 1.0.6 | [v1.0.6](https://github.com/abcrabbit/dsh-plugin-browser-control/releases/tag/v1.0.6) | [v1.0.6](https://gitee.com/bcrabbit/dsh-plugin-browser-control/releases/tag/v1.0.6) |
| `wechat-bridge` | 0.1.5 | [v0.1.5](https://github.com/abcrabbit/dsh-plugin-wechat-bridge/releases/tag/v0.1.5) | [v0.1.5](https://gitee.com/bcrabbit/dsh-plugin-wechat-bridge/releases/tag/v0.1.5) |

> `preview-popout` 的原生窗口壳不随单插件 zip 分发，仍需从本整包运行 `setup\build-native.ps1`（仅 Windows）。

## 兼容性

- 适配 DSH **0.4.1-alpha.1**（插件声明 `engines.dsh: ^0.4.1-alpha.1`，接受 0.4.1.x 系列）；DSH 0.4.0 及更早版本请使用 v1.6.0
- 插件源码不含任何个人数据、凭据或业务内容（本机配置在运行后由各插件自行生成，文件已在 `.gitignore` 中排除）
- 自用分享，不保证长期维护

## 更新

- 普通人：重新下载 ZIP，覆盖 `plugins` 目录，重启 DSH
- 用 Git 的：`git pull`

## 更新记录

- **v1.6.1**（2026-12-30）适配 DSH **0.4.1-alpha.1**，10 个插件统一改为 `engines.dsh: ^0.4.1-alpha.1` 并升一个补丁版本：
  - **修复真实兼容问题**：`deliverable-hover-menu` **1.0.7** —— `workspaceFiles.stat({ sessionId, workspaceRoot }, path)` 自 DSH 0.4.0-alpha.2 起已改为 `scopeOf(sessionId)` + `stat(scope, { path, hostId? }, signal)`；原代码在 0.4.1 上虽然显示已加载，但“复制文件 / 复制完整路径”会失败。现已改用 Session 授权根和显式 `WorkspaceLocation`，多本地根时的相对路径按官方交付物逻辑返回 409，并新增 17 项回归自测（17/17 通过）。
  - `deepseek-usage` **1.5.3**：账户客户端版本元数据同步为 `0.4.1-alpha.1`；0.4.1 移除的账户方法本插件未使用，余额面板与 4 小时定时抓取继续正常（最近一次 2026-12-30 09:45 三平台更新、无失败）。
  - 其余 8 个插件已逐项核对 0.4.1 迁移说明并升级兼容基线：`deliverable-link-route` **1.0.4**、`preview-popout` **1.0.8**、`prompt-enhance` **1.0.5**、`screenshot-insert` **1.3.6**、`session-delete-v3` **3.0.6**、`token-usage-display` **1.2.2**、`browser-control` **1.0.6**（扩展仍 **1.0.1**）、`wechat-bridge` **0.1.5**；业务代码无需改动。
  - 0.4.1 上实测：10 个插件全部 active；浏览器控制 `browser status` 正常、微信 `wechat_inbox` 可读取；界面组件正常渲染；Host 路由均已注册。DSH 0.4.0 及更早版本请继续使用 v1.6.0。
- **v1.6.0**（2026-12-24）适配 DSH **0.4.0-alpha.1**：DSH 升级后 10 个插件因 `engines.dsh: ^0.3.0-rc.1` 被新版拒绝加载；现已全部改为 `^0.4.0-alpha.1` 并升级补丁版本——`deepseek-usage` **1.5.2**（账户客户端版本元数据同步为 0.4.0-alpha.1）、`deliverable-hover-menu` **1.0.6**、`deliverable-link-route` **1.0.3**、`preview-popout` **1.0.7**、`prompt-enhance` **1.0.4**、`screenshot-insert` **1.3.5**、`session-delete-v3` **3.0.5**、`token-usage-display` **1.2.1**、`browser-control` **1.0.5**（扩展仍为 1.0.1）、`wechat-bridge` **0.1.4**。在 0.4.0-alpha.1 上逐个重新加载并核对：10 个插件全部 active；deepseek-usage、token-usage-display、prompt-enhance、screenshot-insert 的界面元素正常渲染；`browser status` 正常、微信工具返回消息；各插件 Host 路由均已注册；对 0.4 指南中的失效 API（旧服务键、布尔监听器参数、`workspace.path`、`renameWorkspace`、`newFilePreview` 等）逐一核对源码，无需改动调用代码。若你的 profile 里仍有 `ui-sidebar-documentpreview.newFilePreview`，可删除（新版已忽略该字段）。旧版本请使用 v1.5.5。
- **v1.5.5**（2026-12-16）`browser-control` 升到 **1.0.4**（扩展 **1.0.1**）：修复扩展在 DSH 未运行时留下 `WebSocket ... net::ERR_CONNECTION_REFUSED` 错误记录的问题——Host 每 15 秒刷新桥心跳，扩展只在心跳新鲜时才连接，DSH 关闭/重启期间不再产生失败连接；token 改由 `Sec-WebSocket-Protocol` 发送并从连接 URL 剥离（错误日志不再泄露 token）；修复受控标签页被关闭或变为受保护页面时的 `No tab with given id` / 误选 `chrome://` 页面问题。升级后请在 `chrome://extensions` 点该扩展的「重新加载」（旧扩展需手动重载一次），旧「错误」记录点「全部清除」。其余插件同 v1.5.4。
- **v1.5.4**（2026-12-15）`deepseek-usage` 升到 **1.5.1**：GLM 平台用量只跟随日期范围，不随 DeepSeek 模型筛选归零（与本地用量口径一致）。其余插件同 v1.5.3。
- **v1.5.3**（2026-12-15）`deepseek-usage` 升到 **1.5.0**：接入 GLM 费用账单历史——可将 BigModel「财务 → 费用账单 → 费用明细」导出的 xlsx 用 `tools/import-glm-bills.py` 汇总为 GLM 平台 Token/调用（本次导入 2026-07-28 ~ 12-14 共 742,263,465 Token、71,701 次调用）；总览表格、总览/GLM 条形图悬停与 GLM 分区均显示 GLM 平台 Token/调用，并单列「不区分输入输出」Token。其余插件同 v1.5.2。
- **v1.5.2**（2026-12-15）`deepseek-usage` 升到 **1.4.1**：Token 用量总览改为对齐表格（平台 / 模型 · Token · 调用次数 · 数据来源，含合计行）；总览与各平台条形图新增悬停卡片，显示当天合计、各平台 Token/调用以及各模型的 Token/调用明细（DeepSeek 每日也给出模型拆分）。其余插件同 v1.5.1。
- **v1.5.1**（2026-12-15）`deepseek-usage` 升到 **1.4.0**：余额 / Token 详情页统计口径对齐——卡片统一显示「累计消费」或「—（原因）」；DeepSeek 卡片新增累计消费（平台账单全量）；GLM / Kimi 平台不提供 Token/调用明细且本机无直连记录时显示 —（不再显示 0）；MiniMax 新增近 30 天消费；总览纳入「本机其他模型」并使合计与各行一致；新增数据来源与口径说明。其余插件同 v1.5.0。
- **v1.5.0**（2026-12-14）新增 3 个插件：`token-usage-display`（会话费用，v1.2.0，按模型计价、点击看明细）、`browser-control`（浏览器控制，v1.0.3）、`wechat-bridge`（微信桥接，v0.1.3）；`deepseek-usage` 升到 1.3.3（余额自动刷新 2 小时 → 4 小时）；`preview-popout` 升到 1.0.6（移除一段写死在本机验证目录的诊断日志代码）。随包版本：`screenshot-insert` 1.3.4、`prompt-enhance` 1.0.3、`deliverable-hover-menu` 1.0.5、`deliverable-link-route` 1.0.2、`preview-popout` 1.0.6、`session-delete-v3` 3.0.4、`deepseek-usage` 1.3.3、`token-usage-display` 1.2.0、`browser-control` 1.0.3、`wechat-bridge` 0.1.3。发布前做了脱敏：本机 `data/`、桥配对配置、扫码登录页均不进包。
- **v1.4.0**（2026-12-14）适配 DSH **0.3.0-rc.1**：移除已下线的 `connection` 鉴权与旧桌面文件接口、改用新 API；全部插件声明 `engines.dsh: ^0.3.0-rc.1` 并统一中文名。随包版本：`screenshot-insert` 1.3.4、`deepseek-usage` 1.3.2、`deliverable-hover-menu` 1.0.5、`deliverable-link-route` 1.0.2、`preview-popout` 1.0.5、`prompt-enhance` 1.0.3、`session-delete-v3` 3.0.4
- **v1.3.2**（2026-11-22）screenshot-insert 1.3.1：客户端截图流程修复
- **v1.3.1**（2026-11-21）修复包名调整后客户端插件失效的问题（模块 id 动态解析）
- **v1.3.0**（2026-11-21）screenshot-insert 1.3.0（跨屏截图 + 窗口选择）；deepseek-usage 1.2.1
- **v1.2.0**（2026-11-21）包名去掉 `@local` 前缀，新增插件索引（可在「发现」页直接安装）
- **v1.1.0**（2026-11-21）`deepseek-usage` 升到 1.2.0：新增 UncensoredLLM 中转余额与本机 Token 用量；适配 DSH 0.2.2-rc.5
- **v1.0.1**（2026-11-17）preview-popout 修复：预热窗口不再自己弹出来（只有真正拖出或恢复失败时才显示）
- **v1.0.0** 首个版本：7 个插件 + 安装说明
