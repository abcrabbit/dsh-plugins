# 企业微信（WeCom）接口协议参考

> 主题：群机器人 Webhook（出站推送）与 智能机器人（入站回调）两类接口的当前协议细节
> 调研日期：2026-12-09
> 适用对象：消息桥接 / 双向转发的实现者

## 取证说明（重要）

1. `developer.work.weixin.qq.com` 的文档页是 JS 渲染的，直接 HTTP GET 只能拿到 `<title>`，拿不到正文。本报告的官方事实来自三处：
   - 官方文档页在搜索引擎索引中的**渲染后正文片段**（下文引用官方页面 URL，均属官网 `developer.work.weixin.qq.com/document/path/…`）；
   - 官方**开发者社区**中企业微信工作人员的公开回复（`developer.work.weixin.qq.com/community/question/detail?content_id=…`）；
   - 少量可交叉验证的第三方实现/博客，**一律标注「非官方来源」**。
2. 凡是官方页面未明确、仅有社区或第三方口径的，均标注「未核实」或「社区口径」。**不存在编造的字段名**。
3. 关键结论后附来源链接；同一结论尽量给官方链接。

## 0. 四类入口能力速览

| 接入方式 | 能否主动推送 | 能否接收用户消息 | 回调消息格式 | 是否需要公网回调地址 |
|---|---|---|---|---|
| 群机器人（「消息推送」，原群机器人）Webhook | 能 | **不能（单向）** | 请求为 JSON，无回调 | 否，纯出站 |
| 智能机器人 · API 模式 · URL 回调 | 能（被动回复 / response_url / 主动回复） | 能（单聊 + **群聊需 @机器人**） | 加密 **JSON** | 是（需企业主体备案域名） |
| 智能机器人 · API 模式 · 长连接（WebSocket） | 能（`aibot_send_msg`） | 能 | **明文 JSON**（无需解密） | 否 |
| 自建应用 · 接收消息回调 | 能（应用消息 send） | 能（**仅单聊/事件，不支持群聊消息**） | 加密 **XML** | 是 |
| 微信客服 · 回调 | 能（`kf/send_msg`） | 能（**回调仅通知 + `sync_msg` 拉取**） | 加密 XML 事件 | 是 |

来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)、[智能机器人 URL 回调概述（101908）](https://developer.work.weixin.qq.com/document/path/101908)、[智能机器人接收消息（101842）](https://developer.work.weixin.qq.com/document/path/101842)、[消息格式（90239，自建应用 XML）](https://developer.work.weixin.qq.com/document/path/90239)、[微信客服接收消息和事件（94670）](https://developer.work.weixin.qq.com/document/path/94670)

---

## A. 企业微信群机器人 Webhook（出站推送）

### A1. URL 形式与 key 来源

- 请求地址固定为：
  `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=KEY`
  官方示例：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa`
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)、[旧版同页（91770）](https://developer.work.weixin.qq.com/document/path/91770)
- `KEY` 是创建机器人时生成的 UUID 形式字符串，**只存在于 webhook URL 中**，没有独立"密钥"字段。
- 获取路径（PC 客户端）：打开目标群 → 右上角「群设置」→「群机器人」→「添加机器人」（或「添加」）→ 新建机器人 → 创建完成页/详情页展示该机器人**特有的 webhook URL**，复制其中的 `key=` 部分即可。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)；创建路径亦见非官方来源：[腾讯云文档「使用企业微信群接收告警通知」](https://cloud.tencent.com/document/product/248/50413)、[企业微信开发者社区提问（content_id=16812945605323762423）](https://developer.work.weixin.qq.com/community/question/detail?content_id=16812945605323762423)
- 官方特别警告：**webhook 地址等同凭证**，切勿分享到 GitHub、博客等公开位置，否则他人可直接往群里发垃圾消息。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)
- 请求方式：`POST`（HTTPS），`Content-Type: application/json`。

### A2. 各消息类型的确切字段与限制

官方当前支持 **8 种**：`text`、`markdown`、`markdown_v2`、`image`、`news`、`file`、`voice`、`template_card`。
→ 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)

#### A2.1 text

```json
{"msgtype":"text","text":{"content":"内容","mentioned_list":["wangqing","@all"],"mentioned_mobile_list":["13800001111","@all"]}}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `content` | 是 | 文本内容，**最长不超过 2048 字节**，必须 UTF-8 编码 |
| `mentioned_list` | 否 | userid 列表，提醒群中指定成员（@某人）；`@all` 表示提醒所有人 |
| `mentioned_mobile_list` | 否 | 手机号列表，提醒手机号对应的群成员；`@all` 表示提醒所有人 |

→ 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)；字段口径亦见官方社区回复：[content_id=16910887597476498728](https://developer.work.weixin.qq.com/community/question/detail?content_id=16910887597476498728)

要点：
- **只有 `text` 支持 @成员**；`markdown` 不能 @人。
- `mentioned_mobile_list` 中的手机号是否必须属于本企业通讯录、是否需带国家码 —— **未核实**（官方页面只写"手机号列表"）。

#### A2.2 markdown

```json
{"msgtype":"markdown","markdown":{"content":"**加粗**\n# 标题"}}
```

- `content` 必填，**最长不超过 4096 字节**（另有社区实测反馈存在 2048 字节即被拒/截断的情况，见下方"存疑"）。
  → 官方 4096：来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)
  → 存疑证据（社区，非官方结论）：[群机器人发送 text、markdown 消息大小限制不明确？](https://developer.work.weixin.qq.com/community/question/detail?content_id=16503784626002295526)
- **支持的语法子集**（官方明列）：
  - 标题：1～6 级，`# 与文字之间必须有空格`
  - 加粗：`**文字**`
  - 链接：`[文本](url)`
  - 行内代码：`` `code` ``
  - 引用：`>`
  - 字体颜色：`<font color="info">绿色</font>`、`<font color="comment">灰色</font>`、`<font color="warning">橙红色</font>`（**仅这 3 种内置颜色**，不识别 `#FF0000` 这类任意色值）
  → 来源：[消息推送配置说明（91770/99110）](https://developer.work.weixin.qq.com/document/path/91770)、[官方社区回复：只支持 3 种内置颜色](https://developer.work.weixin.qq.com/community/question/detail?content_id=16770893286160223756)
- **换行**：在 JSON 的 `content` 字符串里用 `\n`（即 JSON 转义的换行符）；多行引用/列表也靠 `\n` 拼接。官方示例即用 `\n`。
  → 来源：[应用推送消息（90248）markdown 示例](https://developer.work.weixin.qq.com/document/path/90248)
- 官方明确**不支持**表格/HTML 表格；markdown 中内嵌图片（`![](url)`）的可用性 —— **未核实**。
  → 不支持表格：官方社区回复 [content_id=16821174333224465405](https://developer.work.weixin.qq.com/community/question/detail?content_id=16821174333224465405)

**存疑（重要）**：官方文档写 markdown 上限 4096 字节，但社区有多起「超过约 2048 字节报错/被截断」的反馈，也有「2048 就能发、再大不行」的结论。实现时**按 2048 字节保守分片**最稳妥。

#### A2.3 markdown_v2

- `msgtype: "markdown_v2"`，内容字段仍为 `markdown_v2.content`；官方文档将其列为消息推送支持的 8 种类型之一，语法为扩展版（支持表格、代码块等）。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)
- **存疑**：客户端渲染与企业/版本相关性大，社区有明确"当前机器人不支持 markdown_v2 / 只支持 text、markdown"的反馈。语法细节与字节上限 —— **未核实**，建议联调验证后再用。
  → 社区反馈：[企微机器人为何如今仍不支持 markdown_v2 格式消息？](https://developer.work.weixin.qq.com/community/question/detail?content_id=16766089815130649905)

#### A2.4 image

```json
{"msgtype":"image","image":{"base64":"BASE64_STR","md5":"MD5_STR"}}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `base64` | 是 | 图片内容的 base64 编码 |
| `md5` | 是 | **图片内容（base64 编码前）** 的 md5 值 |

- 限制：图片（**base64 编码前**）最大不超过 **2MB**，仅支持 **JPG、PNG**。
- `md5` 的计算对象是**原始二进制**而非 base64 字符串；hex 大小写官方未明示（社区实现普遍用 32 位小写 hex）——大小写要求 **未核实**。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)、[官方社区回复（图片 md5 为编码前）](https://developer.work.weixin.qq.com/community/question/detail?content_id=16600967722051701670)
- 请求体因此约为原始图片的 4/3 + 元数据，单条请求体可能达 ~2.7MB，注意网关/客户端 body 上限。

#### A2.5 news（图文）

```json
{"msgtype":"news","news":{"articles":[{"title":"标题","description":"描述","url":"https://example.com","picurl":"https://example.com/a.png"}]}}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `articles` | 是 | 图文消息数组，**一个消息支持 1～8 条** |
| `articles[].title` | 是 | 标题，**不超过 128 字节**，超出自动截断 |
| `articles[].description` | 否 | 描述，**不超过 512 字节**，超出自动截断 |
| `articles[].url` | 是 | 点击后跳转的链接 |
| `articles[].picurl` | 否 | 图片链接 |

→ 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)、[官方社区回复（articles 1～8 条及各字段字节数）](https://developer.work.weixin.qq.com/community/question/detail?content_id=16878630800970374505)

#### A2.6 file（含上传接口）

```json
{"msgtype":"file","file":{"media_id":"MEDIA_ID"}}
```

上传接口（先上传拿 `media_id`）：

- 请求：`POST https://qyapi.weixin.qq.com/cgi-bin/webhook/upload_media?key=KEY&type=file`
- Content-Type：`multipart/form-data`
- **文件表单字段名：`media`**；`filename` 决定消息里展示的文件名
- 大小：所有类型文件必须 **> 5 字节**，普通文件（file）**≤ 20MB**（整体口径 5B～20MB）
- 返回 `media_id`
- **`media_id` 仅 3 天内有效**，且 **只能被"上传它的那个机器人"使用**（跨机器人/跨 webhook 不可用）
- `type` 还可取 `image` / `voice` / `video` / `file`
  → 来源：[消息推送配置说明（99110，文件上传接口节）](https://developer.work.weixin.qq.com/document/path/99110)
  → 字段名/限制的非官方交叉验证：[企业微信社区回复（media_id 3 天有效）](https://developer.work.weixin.qq.com/community/question/detail?content_id=16834073726285779410)、[Grapecity 社区帖（"文件标识名为 media"、5B~20M、3 天）](https://gcdn-cdn.grapecity.com.cn/showtopic-220473-1-1.html)、[Gitee MudWechat 接口参考](https://gitee.com/mudtools/MudWechat/blob/6605cb96b00c1531215e87654a0564016d8cb8a6/Documents/Mud.Wechat/reference/Work/Webhook/Webhook.md)
- 上传接口的完整响应体字段（如 `type`、`created_at`）——**未核实**，实现时只依赖 `errcode`/`errmsg`/`media_id` 三个字段更稳。

#### A2.7 voice（语音）

```json
{"msgtype":"voice","voice":{"media_id":"MEDIA_ID"}}
```

- 需先经 `upload_media?type=voice` 上传获得 `media_id`。
- 限制：**≤2MB**、**播放时长 ≤60 秒**、**仅 AMR 格式**（与素材上传口径一致；webhook 专属口径官方未单列，属交叉印证）。
  → 来源：[消息推送配置说明（99110，八种类型含 voice）](https://developer.work.weixin.qq.com/document/path/99110)、[上传临时素材（90253，2MB/60s/AMR）](https://developer.work.weixin.qq.com/document/path/90253)；非官方交叉：[MudWechat 接口参考](https://gitee.com/mudtools/MudWechat/blob/6605cb96b00c1531215e87654a0564016d8cb8a6/Documents/Mud.Wechat/reference/Work/Webhook/Webhook.md)

#### A2.8 template_card（模板卡片）

```json
{"msgtype":"template_card","template_card":{"card_type":"text_notice","source":{"desc":"来源"},"main_title":{"title":"主标题","desc":"辅助信息"},"card_action":{"type":1,"url":"https://example.com"}}}
```

- `template_card` 支持的卡片类型共 5 种：`text_notice`（文本通知）、`news_notice`（图文通知）、`button_interaction`（按钮交互）、`vote_interaction`（投票选择）、`multiple_interaction`（多项选择）。
- 结构性字段：
  - `card_type`（必填）：卡片类型
  - `source`（可选）：来源样式（`icon_url`、`desc`、`desc_color`）
  - `main_title`（可选）：`title` + `desc`
  - `sub_title_text`（可选）
  - `horizontal_content_list`（可选）：键值列表
  - `jump_list`（可选）：跳转列表
  - `card_action`（**`text_notice` 中为必填**）：`type`（1=跳转 URL，2=跳转小程序）+ `url`
- **最小可用字段** = `card_type` + `card_action`（`text_notice` 下 `card_action` 必填；实际展示通常还需要 `main_title.title`）。
- 交互类卡片（`button_interaction` / `vote_interaction` / `multiple_interaction`）依赖"机器人有回调 URL"来回传用户操作；**群机器人 webhook 没有回调通道**，这类卡片在群机器人场景下发是否会报错 —— **未核实**，建议只用 `text_notice` / `news_notice`。
  → 来源：[模板卡片类型（101032）](https://developer.work.weixin.qq.com/document/path/101032)、[结构体说明（101839，适用于被动回复/主动回复/主动推送）](https://developer.work.weixin.qq.com/document/path/101839)

### A3. 频率限制与消息体大小上限

- **频率**：**每个机器人发送的消息不能超过 20 条/分钟**。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)；官方社区多次确认：[content_id=16607715120317465477](https://developer.work.weixin.qq.com/community/question/detail?content_id=16607715120317465477)、[content_id=16804063819441175659](https://developer.work.weixin.qq.com/community/question/detail?content_id=16804063819441175659)
- 超限表现：一般返回 `45009 api freq out of limit`；也有社区反馈高峰期消息会被**静默丢弃**（仍返回成功），因此必须本地限流。
  → 非官方/社区口径：[官方社区「消息推送超限影响」](https://developer.work.weixin.qq.com/community/question/detail?content_id=16844766353154202020)
- **内容大小上限**（逐类型）：
  - `text.content`：**2048 字节**（UTF-8）
  - `markdown.content`：**4096 字节**（官方；但见 A2.2 的 2048 存疑）
  - `image.base64`：原始图 **2MB**（JPG/PNG）
  - `voice`：**2MB** / **60 秒** / AMR
  - `file`：**5B～20MB**
  - `news.articles`：**1～8 条**；`title` ≤128B；`description` ≤512B
  - 整个 HTTP 请求体的上限官方未给统一数值 —— **未核实**（由上面各类型限制间接约束）
- 频率策略在整企业/整 webhook 维度共享，一个机器人超频不影响其他机器人，但同一机器人多场景共用 20 条/分钟额度。

### A4. 成功/失败响应体 JSON 结构与常见错误码

- 成功：`{"errcode":0,"errmsg":"ok"}`
- 失败（密钥类）：
  ```json
  {"errcode":93000,"errmsg":"invalid webhook url, hint: [1793177159155540301188613], from ip: 14.145.48.12, more info at https://open.work.weixin.qq.com/devtool/query?e=93000"}
  ```
- 失败（频率类）：`{"errcode":45009,"errmsg":"api freq out of limit, hint: [...], from ip: ..., more info at ..."}`

| errcode | 含义 | 处理建议 |
|---|---|---|
| `0` | 成功 | — |
| `45009` | `api freq out of limit` 频率超限 | 本地滑动窗口限流（20 条/分钟），退避重试 |
| `93000` | `invalid webhook url` / key 无效 / 机器人已被移除出群 | 校验 key，检查机器人是否还在群里 |
| 其它 | 见全局错误码 | 按 hint 调整参数 |

- **HTTP 状态码恒为 200 不代表成功**，必须解析 body 里的 `errcode`。
- 93000 的中文解释（"机器人 webhookurl 不合法或者机器人已经被移除出群"）来自官方社区回复：[content_id=16548702176457976319](https://developer.work.weixin.qq.com/community/question/detail?content_id=16548702176457976319)；`45009`/`93000` 的实测说明见非官方来源：[360 技能中心 Wework](https://skillhub.360.com/skills/wework)
- 错误码总表参考：[全局错误码（90313）](https://developer.work.weixin.qq.com/document/path/90313)

### A5. 群机器人 webhook 是单向的（关键结论）

**群机器人（「消息推送」/Webhook）只能"往群里发"，不能接收任何用户消息或 @ 它的事件。**

- 官方文档对该接口的定义只有"向其发起 HTTP POST 请求，即可实现给该群组发送消息"，全文没有任何接收/回调机制。
  → 来源：[消息推送配置说明（99110）](https://developer.work.weixin.qq.com/document/path/99110)
- 官方工作人员明确回复：**"目前群机器人不支持接收消息"**；另有"现在群机器人只能单向往群里发送消息，不能接收群成员 @ 它的消息"。
  → 来源：[官方社区回复 content_id=16669612123746934122](https://developer.work.weixin.qq.com/community/question/detail?content_id=16669612123746934122)、[官方社区回复 content_id=16619712094616953500](https://developer.work.weixin.qq.com/community/question/detail?content_id=16619712094616953500)
- 想做到"收消息 + 回复"，必须换用：
  1. **智能机器人**（API 模式，URL 回调或长连接）—— 唯一同时支持"群聊 @ 机器人 + 单聊"的官方双向通道；
  2. **自建应用** —— 能收消息，但**只能收单聊/事件，收不到群聊消息**。
  → 来源：[官方社区回复：应用接收消息收不到群聊消息](https://developer.work.weixin.qq.com/community/question/detail?content_id=16631407170113412029)、[官方社区回复：暂不支持群聊消息回调](https://developer.work.weixin.qq.com/community/question/detail?content_id=16704841352674038294)
- 结论：**A 类接口适合做"通知/告警出站通道"，不适合做对话机器人。**做双向 bridge 必须走 B 类（智能机器人）。

---

## B. 企业微信「智能机器人」接收消息（入站回调）

> 本节以 **API 模式 + URL 回调（Webhook）** 为主线；B8 给出长连接（WebSocket）备选。
> 同一功能存在两代文档编号（1010xx 与 1018xx），协议一致，本报告以较新的 1018xx 为主。

### B1. 如何开启、需要哪些参数

- 创建机器人：企业微信管理后台 → **工作台 → 智能机器人 → 新建机器人**（官方"开发前必读"）；
  另一入口：**管理后台 → 智能专区 → 数据与智能专区 → 授权和使用 → 通过智能机器人使用**。
  → 来源：[智能机器人开发前必读（101805）](https://developer.work.weixin.qq.com/document/path/101805)、[企业微信帮助中心「如何使用智能机器人」](https://open.work.weixin.qq.com/help2/pc/21663)
- 开启 API 模式：进入**机器人编辑页 → 切换为 API 模式**；连接方式二选一：
  - **URL 回调（Webhook）**：企业微信把消息/事件 POST 到你的公网 URL；
  - **长连接（WebSocket）**：你主动连企业微信，无需公网地址。
  → 来源：[智能机器人开发前必读（101805）](https://developer.work.weixin.qq.com/document/path/101805)
- 选择 URL 回调后需填 **3 个配置项**：

| 配置项 | 说明 |
|---|---|
| `URL` | 你的回调地址（公网可达、企业主体备案域名，见 B7） |
| `Token` | 用于生成签名，校验回调来源合法性（自定义字符串） |
| `Encoding-AESKey` | 消息体加解密密钥，**长度固定 43 个字符** |

  → 来源：[智能机器人 URL 回调概述（101908）](https://developer.work.weixin.qq.com/document/path/101908)、[概述（101840）](https://developer.work.weixin.qq.com/document/path/101840)
- 凭证区别（实现时别混）：
  - URL 回调 → `Token` + `Encoding-AESKey`
  - 长连接 → `BotID` + `Secret`
  - 主动调 OpenAPI（发送/取内容）→ 需先用机器人 `ID` + `Secret` 走 [获取调用凭证（101910）](https://developer.work.weixin.qq.com/document/path/101910) 换取 token
  → 来源：[智能机器人开发前必读（101805）](https://developer.work.weixin.qq.com/document/path/101805)

### B2. URL 验证（GET echostr）的完整流程与签名算法

企业微信在你保存回调配置时，会向 URL 发一条 **GET** 请求：

```
GET https://your.domain/path?msg_signature=xxx&timestamp=13500001234&nonce=123412323&echostr=ENCRYPT_STR
```

处理步骤：

1. **验签**：把 `Token`、`timestamp`、`nonce`、`echostr`（POST 场景则用 `encrypt`）**四个值按字典序排序（sort 的是"参数值"，不是参数名）**，直接拼接成一个字符串，做 SHA1，结果转 **32 位小写十六进制**，与 `msg_signature` 比对。
   官方原文：`sort 的含义是将参数值按照字母字典排序，然后从小到大拼接成一个字符串`；`sha1 处理结果要编码为可见字符……即 16 进制（%02x）格式，全部小写`。
   → 来源：[加解密方案说明（90968）](https://developer.work.weixin.qq.com/document/path/90968)、[智能机器人加解密方案（101841）](https://developer.work.weixin.qq.com/document/path/101841)（`msg_signature` 为 Token、timestamp、nonce、encrypt 四参数拼接后 SHA1）
2. **解密 `echostr`**：用 `EncodingAESKey` 解出 `random(16) + msg_len(4) + msg + receiveid`，其中 `msg` 就是 echostr 的明文（智能机器人 `receiveid` 按**空字符串**处理）。
   → 来源：[回调和回复的加解密方案（101033）](https://developer.work.weixin.qq.com/document/path/101033)、[官方社区回复：receiveid 填空字符串](https://developer.work.weixin.qq.com/community/question/detail?content_id=16825941082851650695)
3. **返回**：在响应体里**直接返回解密后的 echostr 明文字符串**（纯文本，不要 JSON 包裹、不要加引号、不要返回 XML），HTTP 200。
   → 来源：[回调和回复的加解密方案（101033）](https://developer.work.weixin.qq.com/document/path/101033)、[官方社区回复：需解密并返回明文 echostr](https://developer.work.weixin.qq.com/community/question/detail?content_id=16827677314093177960)

常见失败提示：`echostr校验失败，请您检查是否正确解密并输出明文echostr`；`AesException: 解密后得到的buffer非法`（多因 `receiveid` 传错、AESKey 未补 `=`、IV 取错）。可用官方回调测试工具联调：`https://developer.work.weixin.qq.com/resource/devtool`。

> 注意：**GET 验签用 `echostr`，POST 验签用 `encrypt`**，两者都是四值排序拼接，别漏了第 4 个值（社区最常见的坑）。

### B3. 接收消息（POST）的加密方式与解密步骤

请求形态：

- `POST` 到回调 URL，URL query 仍带 `msg_signature`、`timestamp`、`nonce`；
- **请求体是 JSON**，密文在 `encrypt` 字段：`{"encrypt":"..."}`（注意：**不是 XML**，这是与自建应用最大的区别）。
  → 来源：[智能机器人加解密方案（101841）](https://developer.work.weixin.qq.com/document/path/101841)、[官方社区回复：回调消息是 POST 且为 JSON 格式](https://developer.work.weixin.qq.com/community/question/detail?content_id=16864508750124577566)、[官方社区回复：接收 URL 方式下接收消息与被动回复均加密](https://developer.work.weixin.qq.com/document/path/100719)

解密步骤（严格按顺序）：

1. **验签**：`sha1( sort([Token, timestamp, nonce, encrypt]) 按值字典序拼接 )`，小写 hex，与 URL 里的 `msg_signature` 比对。
2. **由 EncodingAESKey 得到 AESKey**：`AESKey = Base64_Decode(EncodingAESKey + "=")`。`EncodingAESKey` 是 43 字符（a-z/A-Z/0-9），本身是 AESKey 的 Base64 编码，**解码前必须在其末尾补一个 `=`**，解出 **32 字节**。
3. **AES-256-CBC 解密**：`IV = AESKey 的前 16 字节`；对 `encrypt` 做 Base64 解码得到密文后解密。
4. **去填充**：`PKCS#7`（微信/企微口径的补位，块长 32 字节），去掉末尾补位字节。
5. **拆明文**：明文结构为
   `random(16 字节) + msg_len(4 字节) + msg + receiveid`
   - `msg_len`：**4 字节、网络字节序（大端）**，是 `msg` 的字节数；
   - **智能机器人场景 `receiveid` 为空字符串**（企业内部智能机器人直接传空串）；自建应用场景才有值（CorpID）。
   取中间 `msg` 字段即为消息明文。
   → 来源：[加解密方案说明（90968）](https://developer.work.weixin.qq.com/document/path/90968)（拼接式：`random(16B) + msg_len(4B) + msg + receiveid`、`msg_len` 为网络字节序）、[智能机器人加解密方案（101841）](https://developer.work.weixin.qq.com/document/path/101841)、[回调和回复的加解密方案（101033，receiveid 为空串）](https://developer.work.weixin.qq.com/document/path/101033)
6. **解析 `msg`**：智能机器人的 `msg` 是 **JSON 字符串**（不是 XML），转成结构化对象后处理。

### B4. 明文消息结构（JSON）与样例

智能机器人回调的**所有消息类型**都带以下通用字段：

| 字段 | 说明 |
|---|---|
| `msgid` | 消息 id（去重键） |
| `aibotid` | 智能机器人 id |
| `chatid` | 会话 id，**仅群聊类型时返回** |
| `chattype` | 会话类型：`single`（单聊）/ `group`（群聊） |
| `from.userid` | 操作者 userid；若智能机器人创建者为企业超级管理员则为**明文 userid**，否则为企业主体下的**加密 userid** |
| `msgtype` | 消息类型，如 `text` |
| `text.content` | 文本内容 |
| `quote` | 被引用的消息（如有） |
| `response_url` | 用于主动回复的临时 URL（部分回调返回） |

→ 来源：[智能机器人接收消息（101842）](https://developer.work.weixin.qq.com/document/path/101842)、[接收事件（101027）](https://developer.work.weixin.qq.com/document/path/101027)

文本消息样例（字段名与结构来自官方页面示例，`create_time` 字段**未核实**故省略）：

```json
{
  "msgid": "MSGID",
  "aibotid": "AIBOTID",
  "chatid": "CHATID",
  "chattype": "group",
  "from": { "userid": "USERID" },
  "msgtype": "text",
  "text": { "content": "@RobotA hello robot" },
  "response_url": "RESPONSEURL"
}
```

说明：
- 群聊里 `text.content` **带 `@机器人名` 前缀**（官方示例即 `"@RobotA hello robot"`），解析时要剥掉。
- 单聊时 `chatid` 不返回，用 `chattype=single` + `from.userid` 定位会话。
- 其它消息类型（image/voice/file/mixed 等）的字段名 —— **未核实**，请以官方 101842 页为准；实现时先只处理 `text`。

### B5. 被动回复：是否支持、5 秒超时、加密方式、response_url

**结论：智能机器人 URL 回调支持被动回复，但被动回复内容必须加密。**

- 官方原文：接收 URL 方式下"所有回调内容均经过加密处理，**被动回复内容也需加密后返回**"；"回复消息需先按**明文协议构造 JSON 数据包**，再对明文消息进行加密，填入以下协议的 `encrypt` 字段后返回"。
  → 来源：[智能机器人加解密方案（101841）](https://developer.work.weixin.qq.com/document/path/101841)
- 被动回复的响应体是 **JSON**：
  ```json
  {"encrypt":"...","msgsignature":"...","timestamp":1641002400,"nonce":"nonce"}
  ```
  - `encrypt`：加密后的回复 JSON
  - `msgsignature`：消息签名（**全小写字段名**，注意与自建应用 XML 的 `MsgSignature` 不同）
  - `timestamp`：**秒级**时间戳
  - `nonce`：**必须使用回调 URL 里的那个 nonce**
  → 来源：[回调和回复的加解密方案（101033）](https://developer.work.weixin.qq.com/document/path/101033)、[智能机器人加解密方案（101841）](https://developer.work.weixin.qq.com/document/path/101841)
- 明文回复体先按"消息协议"构造（如 `{"msgtype":"text","text":{"content":"..."}}` 或 `{"msgtype":"markdown",...}`），再整体加密进 `encrypt`。
- **超时**：回调必须在 **5 秒内**返回 HTTP 响应，否则企业微信断开连接并**重试，总共重试 3 次**；不回复可返回空串/200。
  → 来源：[接收消息协议说明（90238）](https://developer.work.weixin.qq.com/document/path/90238)、[官方社区回复（5 秒断连 + 重试 3 次）](https://developer.work.weixin.qq.com/community/question/detail?content_id=16696379433656865184)
- **5 秒的两种绕法**（都官方支持）：
  1. **流式回复**：先返回 `finish:false` 的流式消息，处理完再返回 `finish:true`。官方工作人员建议："先返回 `finish` 为 `false` 的响应信息，当相关结果处理完成后，再返回 `finish` 为 `true` 的响应信息"。
     → 来源：[接收消息（100719，流式消息回复/刷新）](https://developer.work.weixin.qq.com/document/path/100719)、[官方社区回复 content_id=16836302428823973767](https://developer.work.weixin.qq.com/community/question/detail?content_id=16836302428823973767)
  2. **`response_url` 异步主动回复**：回调里带回 `response_url`，业务处理完再 POST 到它。
     - **有效期为 1 小时**，**每个 response_url 只能使用一次**
     - **无需加密、无需签名**，直接 POST JSON 消息体
     → 来源：[主动回复消息（101845）](https://developer.work.weixin.qq.com/document/path/101845)、[主动回复消息（101138）](https://developer.work.weixin.qq.com/document/path/101138)；"无需加密/一次性/1 小时"的细节交叉验证（非官方）：[picoclaw wecom_aibot 文档](https://github.com/sipeed/picoclaw/blob/d5c2bc538a60dbaaccc5a644757575caa644677c/docs/channels/wecom/wecom_aibot/README.zh.md)
- **回复频率限制**（回复与主动推送共用）：给某个会话发消息 **30 条/分钟、1000 条/小时**。
  → 来源：[主动推送消息（101837）](https://developer.work.weixin.qq.com/document/path/101837)、[官方社区回复](https://developer.work.weixin.qq.com/community/question/detail?content_id=16911283134865756882)
- 被动回复是否除流式外还接受"普通（非流式）"消息体 —— 官方两代文档表述不一致（100719 只给流式响应格式，101841/101033 只说"按明文协议构造 JSON 数据包"）。社区有"只支持流式"的说法。**此点未核实**，实现建议：优先走流式协议（`stream` + `finish`），或直接用 `response_url`，避免踩 5 秒硬超时。

### B6. 群聊 vs 单聊：如何区分、如何拿群 ID

- `chattype` 直接区分：`single` = 单聊，`group` = 群聊。
- 群聊时返回 `chatid`（会话/群 id），单聊时**不返回** `chatid`。
- 群里**只有 @机器人** 的消息才会回调给你（官方社区：机器人 API 能力"仅能收到 @ 的消息回调"；非 @ 消息收不到）。
  → 来源：[智能机器人接收消息（101842）](https://developer.work.weixin.qq.com/document/path/101842)、[官方社区回复：仅能收到 @ 的消息回调](https://developer.work.weixin.qq.com/community/question/detail?content_id=16887865964308193690)
- 回复到群聊时，被动回复天然回到原会话，无需显式传 `chatid`；用 `response_url` 时也绑定原会话。
- `chatid` 是否可作为稳定群标识长期持久化 —— 实现上可用，但官方未承诺其生命周期 —— **未核实**。

### B7. 服务器要求：公网可达、IP 白名单、可信域名

- **必须公网可达**：URL 回调模式下由企业微信主动 POST 你的地址，必须能从公网访问（建议 HTTPS），且 5 秒内响应。
  → 来源：[智能机器人 URL 回调概述（101908）](https://developer.work.weixin.qq.com/document/path/101908)、[接收消息协议说明（90238）](https://developer.work.weixin.qq.com/document/path/90238)
- **域名要求（智能机器人）**：**已认证企业必须配置"备案主体与当前企业主体相同或有关联关系"的域名**作为回调 URL；**已认证企业不支持 IP 格式的回调 URL**。
  → 来源：[官方社区回复 content_id=16825913894877828075](https://developer.work.weixin.qq.com/community/question/detail?content_id=16825913894877828075)；非官方印证：[腾讯云「将应用发布到企微智能机器人」（需已备案域名）](https://cloud.tencent.com/document/product/1759/121473)
- **回调源 IP**：企业微信从固定 IP 段回调，可用 `GET https://qyapi.weixin.qq.com/cgi-bin/getcallbackip?access_token=ACCESS_TOKEN` 获取，用于**你侧防火墙/安全组入站白名单**。
  → 来源：[获取企业微信回调 IP 段（98988）](https://developer.work.weixin.qq.com/document/path/98988)
- **企微侧是否需要给你配 IP 白名单**：接收回调不需要；"可信 IP / 可信域名"是**你主动调用 OpenAPI** 时的限制（且需可信域名校验文件），与"接收回调"是两件事。智能机器人回调是否还有额外白名单配置 —— **未核实**。
- **无需公网域名的替代**：长连接模式（B8）。

### B8. 同代备选：智能机器人「长连接（WebSocket）」模式

- 连接方式选"长连接"后，用 **BotID + Secret** 主动连企业微信，**不需要公网回调地址、不需要备案域名**。
- 消息以 **明文 JSON** 推送（`aibot_msg_callback`），**无需签名校验与解密**；字段与 B4 基本一致（`body.chattype`、`body.chatid`、`from.userid` 等）。
- 主动推送用 `aibot_send_msg`；频率同样 **30 条/分钟、1000 条/小时/会话**，且**用户需先给机器人发过消息**才能主动推送。
- 多媒体资源在结构体中额外返回 `aeskey` 字段，下载到的资源需用该 aeskey 解密。
  → 来源：[智能机器人长连接（101463）](https://developer.work.weixin.qq.com/document/path/101463)、[接收消息（101834，长连接）](https://developer.work.weixin.qq.com/document/path/101834)、[主动推送消息（101837）](https://developer.work.weixin.qq.com/document/path/101837)
- 对本项目（本地 bridge）而言，长连接可以绕开"公网域名 + 备案"这一硬门槛，值得作为首选；URL 回调则适合已有公网服务的场景。

---

## C. 备选入站方案（简要）

### C1. 企微「自建应用」接收消息回调

与 B（智能机器人）的差异，逐项对照：

| 维度 | 智能机器人（URL 回调） | 自建应用（接收消息） |
|---|---|---|
| 配置入口 | 工作台 → 智能机器人 → API 模式 → URL 回调 | 管理后台 → 应用管理 → 自建应用 → **接收消息 → 设置 API 接收** |
| 配置参数 | URL、Token、Encoding-AESKey | URL、Token、EncodingAESKey（同名三件套） |
| 验签 | 四值排序 SHA1（GET 用 echostr / POST 用 encrypt） | 完全相同 |
| 解密明文里的 `receiveid` | **空字符串** | **企业 CorpID** |
| POST 体格式 | **JSON**（`{"encrypt":...}`） | **XML**（`<xml><ToUserName>corpid</ToUserName><Encrypt>...</Encrypt><AgentID>...</AgentID></xml>`） |
| 明文消息格式 | JSON | **XML** |
| 关键字段 | `msgid`/`aibotid`/`chatid`/`chattype`/`from.userid` | 见下方 XML 字段表（含 `AgentID`，**无** `chatid`/`chattype`） |
| 被动回复 | 加密 **JSON**：`{encrypt,msgsignature,timestamp,nonce}` | 加密 **XML**：`<xml><Encrypt/><MsgSignature/><TimeStamp/><Nonce/></xml>` |
| 群聊消息 | 能（群里 @机器人） | **不能**（官方：暂不支持接收群聊消息） |

→ 来源：[回调配置（90930）](https://developer.work.weixin.qq.com/document/path/90930)、[接收消息协议说明（90238）](https://developer.work.weixin.qq.com/document/path/90238)、[消息格式（90239）](https://developer.work.weixin.qq.com/document/path/90239)、[支持被动回复的事件类型（90241）](https://developer.work.weixin.qq.com/document/path/90241)、[加解密方案说明（90968）](https://developer.work.weixin.qq.com/document/path/90968)

自建应用文本消息 XML 字段（解密后、`Encrypt` 内的明文）：

| 字段 | 说明 |
|---|---|
| `ToUserName` | 企业微信 CorpID（消息接收方，即企业 ID） |
| `FromUserName` | 发送成员 UserID |
| `CreateTime` | 消息创建时间（整型，秒） |
| `MsgType` | 消息类型，文本固定为 `text` |
| `Content` | 文本消息内容 |
| `MsgId` | 消息 id，**64 位整型** |
| `AgentID` | 企业应用的 id（整型，应用设置页可查） |

XML 样例（结构取自官方消息格式页）：

```xml
<xml>
  <ToUserName><![CDATA[ww1234567890abcdef]]></ToUserName>
  <FromUserName><![CDATA[zhangsan]]></FromUserName>
  <CreateTime>1348831860</CreateTime>
  <MsgType><![CDATA[text]]></MsgType>
  <Content><![CDATA[hello]]></Content>
  <MsgId>1234567890123456</MsgId>
  <AgentID>1000002</AgentID>
</xml>
```

→ 来源：[消息格式（90239）](https://developer.work.weixin.qq.com/document/path/90239)；字段清单交叉验证（非官方）：[go-workwx rx_msg 文档](https://raw.atomgit.com/gh_mirrors/go/go-workwx/raw/v2/docs/rx_msg.md)

被动回复（自建应用）：

```xml
<xml>
  <Encrypt><![CDATA[加密后的消息结构体]]></Encrypt>
  <MsgSignature><![CDATA[msg_signature]]></MsgSignature>
  <TimeStamp>timestamp</TimeStamp>
  <Nonce><![CDATA[nonce]]></Nonce>
</xml>
```

- 参数说明（官方）：`Encrypt` = "经过加密的消息结构体"；`MsgSignature` = 消息签名；`Nonce` = 随机数，由企业自行生成。**是加密 XML，不是明文 XML**。
  → 来源：[接收消息协议说明（90238）](https://developer.work.weixin.qq.com/document/path/90238)
- 5 秒超时 + 重试 3 次规则同 B5；不需要回复时返回空串/200。
- **局限**：只能收到"用户发给应用的消息 + 事件"，官方明确**暂不支持群聊消息回调**；用 API 创建的内部群只能用应用推送消息。
  → 来源：[应用推送消息（90248）](https://developer.work.weixin.qq.com/document/path/90248)、[官方社区回复](https://developer.work.weixin.qq.com/community/question/detail?content_id=16704841352674038294)

### C2. 企微「微信客服」回调的差异

与 B 明显不同，注意不要照搬：

- **回调机制是"通知 + 拉取"两段式**：企业微信把事件（不是消息正文）POST 到你的 URL，解密后是 **XML 事件**，`Event` 固定为 `kf_msg_or_event`；你拿到事件里的 `Token` 与 `OpenKfId` 后，再调用 **`sync_msg`** 接口按 `cursor` **主动拉取**具体消息内容。
  → 来源：[微信客服接收消息和事件（94670）](https://developer.work.weixin.qq.com/document/path/94670)、[同步消息 sync_msg（94699）](https://developer.work.weixin.qq.com/document/path/94699)
- 事件 XML 字段（解密后）：`ToUserName`（微信客服企业 ID）、`FromUserName`、`CreateTime`、`MsgType`（`event`）、`Event`（`kf_msg_or_event`）、`Token`（拉取消息用的临时 token）、`OpenKfId`（客服账号 id）。
  → 来源：[微信客服接收消息和事件（94670）](https://developer.work.weixin.qq.com/document/path/94670)
- 消息实体是 **JSON**（`sync_msg` 返回 `msg_list` + `next_cursor`），首次拉取不带 `cursor` 时从 **3 天内**最早的消息开始返回。
  → 来源：[同步消息 sync_msg（94699）](https://developer.work.weixin.qq.com/document/path/94699)
- 配置入口在**微信客服后台的「开发配置」**（URL/Token/EncodingAESKey），而不是"智能机器人"页；加解密算法与 B3 相同（同一套 AES 方案）。
- 场景上以"客户 ↔ 接待人员"的单聊为主，**没有群聊**；发送消息走 `kf/send_msg`。
  → 来源：[微信客服接收消息和事件（94670）](https://developer.work.weixin.qq.com/document/path/94670)、[回调通知（97302）](https://developer.work.weixin.qq.com/document/path/97302)

---

## D. 最小可用实现要点（硬约束）

1. **签名**：`sha1( 把 Token、timestamp、nonce、echostr/encrypt 四个值按字典序排序后直接拼接 )`，取 32 位**小写** hex；GET 验 URL 用 `echostr`，POST 验消息用 `encrypt` —— 别用 3 个参数，别漏第 4 个。
2. **AESKey**：`Base64_Decode(EncodingAESKey + "=")` 得到 **32 字节**（43 字符的 key 必须补 `=` 才能解）；**AES-256-CBC**；**IV = AESKey 前 16 字节**；**PKCS#7 去填充**（块长 32）。
3. **明文结构**：`random(16 字节) + msg_len(4 字节大端/网络字节序) + msg + receiveid`；**智能机器人 receiveid 必须传空字符串**，自建应用才传 CorpID；`msg` 在智能机器人里是 **JSON**，在自建应用里是 **XML**。
4. **被动回复也必须加密**：智能机器人返回 JSON `{encrypt, msgsignature, timestamp(秒级), nonce(用回调 URL 的 nonce)}`；自建应用返回 XML `<xml><Encrypt/><MsgSignature/><TimeStamp/><Nonce/></xml>`。字段名大小写不同，别抄错。
5. **5 秒 / 重试 3 次**：回调必须 5 秒内应答，超时即断连并重试 3 次；不想回复就返回空串。长任务二选一：流式 `finish:false → finish:true`，或 `response_url`（有效期 1 小时、只能用一次、无需加密签名）。
6. **频率**：群机器人 **20 条/分钟/机器人**（超限 `45009`）；智能机器人 **30 条/分钟、1000 条/小时/会话**（回复与主动推送共用）。必须本地限流 + 退避，不能只靠服务端报错。
7. **大小**：text ≤ **2048 字节**、markdown ≤ **4096 字节**（建议按 2048 保守分片）、图片 ≤ **2MB（base64 编码前）** 且 md5 对原始字节算、语音 ≤ **2MB/60s/AMR**、文件 **5B~20MB**、`media_id` **仅 3 天**且只能被同一机器人使用。
8. **入口选型**：群机器人 webhook **单向**，不能收消息；要做双向必须用智能机器人（**URL 回调需公网 + 企业备案域名**；**长连接模式则不需要公网域名**，但要 BotID+Secret）。自建应用回调收不到群聊消息。

---

## E. 未核实 / 存疑清单（实现前需联调确认）

| # | 事项 | 状态 |
|---|---|---|
| 1 | `markdown` 实际上限是 2048 还是 4096 字节 | 官方 4096，社区多例 2048 报错/截断 → **存疑** |
| 2 | `markdown_v2` 语法细节、字节上限、客户端渲染是否生效 | **未核实**（社区有"不支持"反馈） |
| 3 | `mentioned_mobile_list` 是否限本企业通讯录、是否需国家码 | **未核实** |
| 4 | image 的 `md5` 十六进制大小写/编码形式 | 官方只说"编码前的 md5 值" → 大小写**未核实** |
| 5 | 群机器人 `template_card` 的最小必填集（`main_title` 是否实际必填） | 官方标"否" → 实测**未核实** |
| 6 | 群机器人下发交互类卡片（button/vote/multiple）是否直接报错 | **未核实** |
| 7 | 智能机器人除 `text` 外的消息类型字段（image/voice/file/mixed/event） | **未核实**（仅有 text 完整示例） |
| 8 | 智能机器人回调是否有 `create_time` 字段 | **未核实** |
| 9 | 智能机器人是否接受"非流式"的普通被动回复 JSON | 两代文档表述不一致 → **存疑** |
| 10 | 未认证企业能否用公网 IP 作为智能机器人回调 URL | 社区仅对自建应用有过"未认证可用 IP"说法 → **未核实** |
| 11 | 企业微信侧是否需要配置回调 IP 白名单 | 接收回调不需要；可信 IP 影响主动调用 → 细节**未核实** |
| 12 | 微信客服回调解密时 `receiveid` 的取值 | 推测为 CorpID → **未核实** |
| 13 | 群机器人单次请求体总量上限 | **未核实**（受各类型限制间接约束） |
| 14 | `upload_media` 响应除 `media_id` 外的字段（`type`/`created_at`） | **未核实** |

---

## F. 来源清单

### 官方文档（developer.work.weixin.qq.com）

| 文档 | 路径 |
|---|---|
| 消息推送配置说明（群机器人，现行） | https://developer.work.weixin.qq.com/document/path/99110 |
| 消息推送配置说明（群机器人，旧版同页） | https://developer.work.weixin.qq.com/document/path/91770 |
| 上传临时素材（应用侧限制口径） | https://developer.work.weixin.qq.com/document/path/90253 |
| 全局错误码 | https://developer.work.weixin.qq.com/document/path/90313 |
| 智能机器人·开发前必读 | https://developer.work.weixin.qq.com/document/path/101805 |
| 智能机器人·概述（URL 回调） | https://developer.work.weixin.qq.com/document/path/101908 |
| 智能机器人·概述（旧编号） | https://developer.work.weixin.qq.com/document/path/101840 |
| 智能机器人·加解密方案 | https://developer.work.weixin.qq.com/document/path/101841 |
| 智能机器人·接收消息（URL 回调） | https://developer.work.weixin.qq.com/document/path/101842 |
| 智能机器人·接收消息（流式/100719） | https://developer.work.weixin.qq.com/document/path/100719 |
| 智能机器人·回调和回复的加解密方案 | https://developer.work.weixin.qq.com/document/path/101033 |
| 智能机器人·被动回复消息 | https://developer.work.weixin.qq.com/document/path/101031 |
| 智能机器人·接收事件 | https://developer.work.weixin.qq.com/document/path/101027 |
| 智能机器人·主动回复消息（response_url） | https://developer.work.weixin.qq.com/document/path/101845 |
| 智能机器人·主动回复消息（旧编号） | https://developer.work.weixin.qq.com/document/path/101138 |
| 智能机器人·主动推送消息 | https://developer.work.weixin.qq.com/document/path/101837 |
| 智能机器人·获取调用凭证 | https://developer.work.weixin.qq.com/document/path/101910 |
| 智能机器人·长连接 | https://developer.work.weixin.qq.com/document/path/101463 |
| 智能机器人·长连接接收消息 | https://developer.work.weixin.qq.com/document/path/101834 |
| 模板卡片类型 | https://developer.work.weixin.qq.com/document/path/101032 |
| 模板卡片结构体说明 | https://developer.work.weixin.qq.com/document/path/101839 |
| 自建应用·回调配置 | https://developer.work.weixin.qq.com/document/path/90930 |
| 自建应用·接收消息协议说明 | https://developer.work.weixin.qq.com/document/path/90238 |
| 自建应用·消息格式（XML 字段） | https://developer.work.weixin.qq.com/document/path/90239 |
| 自建应用·事件格式 | https://developer.work.weixin.qq.com/document/path/90240 |
| 自建应用·支持被动回复的事件类型 | https://developer.work.weixin.qq.com/document/path/90241 |
| 自建应用·应用推送消息 | https://developer.work.weixin.qq.com/document/path/90248 |
| 加解密方案说明 | https://developer.work.weixin.qq.com/document/path/90968 |
| 获取企业微信回调 IP 段 | https://developer.work.weixin.qq.com/document/path/98988 |
| 微信客服·接收消息和事件 | https://developer.work.weixin.qq.com/document/path/94670 |
| 微信客服·同步消息 sync_msg | https://developer.work.weixin.qq.com/document/path/94699 |
| 微信客服·回调通知 | https://developer.work.weixin.qq.com/document/path/97302 |
| 帮助中心·如何使用智能机器人 | https://open.work.weixin.qq.com/help2/pc/21663 |

### 官方开发者社区（企业微信工作人员公开回复）

| 结论 | 链接 |
|---|---|
| 群机器人不支持接收消息 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16669612123746934122 |
| 群机器人只能单向发送 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16619712094616953500 |
| 群机器人 20 条/分钟 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16607715120317465477 |
| 超限返回 45009 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16804063819441175659 |
| 93000 含义 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16548702176457976319 |
| 图片 md5 为编码前 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16600967722051701670 |
| markdown 仅 3 种内置颜色 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16770893286160223756 |
| markdown 不支持表格 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16821174333224465405 |
| text/markdown 大小限制实测分歧 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16503784626002295526 |
| 5 秒断连 + 重试 3 次 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16696379433656865184 |
| 智能机器人 receiveid 填空串 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16825941082851650695 |
| 智能机器人回调为 POST JSON | https://developer.work.weixin.qq.com/community/question/detail?content_id=16864508750124577566 |
| 智能机器人被动回复需加密 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16845178060707155636 |
| 流式 finish:false → finish:true 绕 5 秒 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16836302428823973767 |
| 智能机器人 30 条/分钟、1000 条/小时 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16911283134865756882 |
| 智能机器人回调域名主体校验（不支持 IP） | https://developer.work.weixin.qq.com/community/question/detail?content_id=16825913894877828075 |
| 群里仅 @ 才会回调 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16887865964308193690 |
| 自建应用收不到群聊消息 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16704841352674038294 |
| 应用接收消息只针对单聊 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16631407170113412029 |
| echostr 需返回明文 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16827677314093177960 |
| media_id 3 天有效 | https://developer.work.weixin.qq.com/community/question/detail?content_id=16834073726285779410 |

### 非官方来源（第三方转载/博客/SDK 文档，已标注交叉验证用途）

| 用途 | 链接 |
|---|---|
| 群机器人创建路径（群设置 → 群机器人 → 添加机器人） | https://cloud.tencent.com/document/product/248/50413 |
| 智能机器人 URL 回调需已备案域名 | https://cloud.tencent.com/document/product/1759/121473 |
| response_url 1 小时/一次性/无需加密 | https://github.com/sipeed/picoclaw/blob/d5c2bc538a60dbaaccc5a644757575caa644677c/docs/channels/wecom/wecom_aibot/README.zh.md |
| 三种入口能力对比（群机器人/智能机器人/自建应用） | https://github.com/endtree-FDE/mimi-agent/blob/main/docs/%E6%B8%A0%E9%81%93-%E4%BC%81%E4%B8%9A%E5%BE%AE%E4%BF%A1.md |
| upload_media 字段名 media、5B~20M、3 天 | https://gcdn-cdn.grapecity.com.cn/showtopic-220473-1-1.html |
| 群机器人 8 类型接口参考 | https://gitee.com/mudtools/MudWechat/blob/6605cb96b00c1531215e87654a0564016d8cb8a6/Documents/Mud.Wechat/reference/Work/Webhook/Webhook.md |
| 错误码 93000/45009 实测 | https://skillhub.360.com/skills/wework |
| 被动回复 5s / response_url 30s 架构对比 | https://cloud.tencent.com.cn/developer/article/2763898 |
