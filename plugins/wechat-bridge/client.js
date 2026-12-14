window.__ModuleLoader__.load({
  id: 'dsh-plugin-wechat-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'wechatBridge'
    const PACKAGE_ID = 'dsh-plugin-wechat-bridge'
    const STYLE_TAG_ID = PACKAGE_ID + '/wechat-bridge.css'
    const ENDPOINT = {
      state: 'dsh-wechat/state',
      config: 'dsh-wechat/config',
      test: 'dsh-wechat/test',
      qr: 'dsh-wechat/longlink/qr',
    }
    /** Status polling while the settings page is open and visible. */
    const POLL_MS = 4000
    /** How long a transient notice stays visible. */
    const NOTICE_MS = 7000

    const zh = {
      'nav': '微信桥接',
      'title': '微信桥接',
      'subtitle': '把 DSH 的结果推送到企业微信群，并把微信里发给机器人的消息收进 DSH。',
      'loading': '正在读取配置…',
      'loadFailed': '无法读取插件状态',
      'save': '保存配置',
      'saving': '正在保存',
      'saved': '已保存',
      'savedAndTested': '已保存并发送测试消息',
      'refresh': '刷新',
      'saveFailed': '保存失败',
      'copy': '复制',
      'copied': '已复制',
      'copyFailed': '复制失败（浏览器未授权剪贴板）',
      'dirty': '有未保存修改',
      'none': '暂无',
      'steps': '① 出站推送 · 企业微信群机器人',
      'pushHint': '在群聊设置里添加群机器人，把 Webhook 地址中 key= 后面的值填到这里。未填写时消息只写入本地日志，不会发到外网。',
      'keyLabel': 'Webhook key',
      'keyPlaceholder': '例如 693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa',
      'showSecrets': '显示密钥明文',
      'secretsHint': '密钥以明文保存在本机 data/config.json，不会上传。',
      'atLabel': '默认 @ 手机号',
      'atHint': '多个手机号用逗号分隔。只对 wechat_send 工具发送生效，自动回复不会 @ 人。',
      'atAllLabel': '同时 @ 所有人',
      'testSend': '保存并发送测试消息',
      'testing': '正在发送',
      'testOk': '测试消息已发送',
      'testLogged': '未配置 key，测试消息只写入本地日志',
      'inboundTitle': '② 入站接收 · 智能机器人',
      'inboundHint': '群机器人只能往外发，收消息要另建「智能机器人」。推荐用长连接：机器人主动连企业微信，不需要公网地址；URL 回调方式则需要公网 HTTPS。',
      'modeLabel': '接收方式',
      'modeLonglink': '长连接（推荐）',
      'modeLonglinkHint': '无需公网地址，只要 BotID + Secret；企业微信后台选「API 模式 → 长连接」。',
      'modeCallback': 'URL 回调',
      'modeCallbackHint': '需要公网 HTTPS 回调地址（隧道/反代 + 备案域名）。',
      'botIdLabel': 'BotID',
      'botIdPlaceholder': '机器人配置页里的 BotID',
      'secretLabel': 'Secret',
      'secretPlaceholder': '长连接专用密钥（与 Token 不同）',
      'wsUrlLabel': '连接地址',
      'wsUrlHint': '默认 wss://openws.work.weixin.qq.com，一般不用改。',
      'qrButton': '用手机企业微信扫码创建机器人',
      'qrManualHint': '扫码会自动创建智能机器人并填入 BotID / Secret；也可以手动填写下面的字段。',
      'qrWaiting': '等待手机确认…',
      'qrWaitingHint': '已打开企业微信扫码页面：用手机企业微信扫码并确认创建，本页会自动检测结果。',
      'qrOpen': '重新打开扫码页面',
      'qrSuccess': '已获取 BotID 和 Secret 并保存',
      'qrFailed': '扫码未完成',
      'qrExpired': '二维码已过期，请重新点击扫码',
      'qrTimeout': '等待扫码超时，请重试或手动填写',
      'lk.idle': '未连接',
      'lk.connecting': '连接中',
      'lk.subscribing': '校验凭据',
      'lk.connected': '已连接',
      'lk.reconnecting': '重连中',
      'lk.kicked': '被新连接顶掉',
      'lk.error': '连接失败',
      'lkAttempts': '重试次数',
      'lkLastEvent': '最近消息',
      'lkBot': 'BotID',
      'lkWs': '服务地址',
      'lkHintNoCreds': '填好 BotID 和 Secret 并启用后会自动连接；连接成功会在状态卡显示「已连接」。',
      'warnLonglinkCreds': '长连接模式还没填 BotID / Secret，无法连接企业微信',
      'summaryInbound': '接收',
      'summaryLonglink': '长连接',
      'summaryCallback': 'URL 回调',
      'enableLabel': '启用回调监听',
      'hostLabel': '监听地址',
      'hostHint': '默认 127.0.0.1 最安全；改成 0.0.0.0 会暴露到局域网。',
      'portLabel': '监听端口',
      'pathLabel': '回调路径',
      'publicUrlLabel': '公网回调地址',
      'publicUrlHint': '填隧道/反代生成的 https 地址（例如 https://hooks.example.com/wecom）。企业微信后台填这个，而不是本地地址。',
      'tokenLabel': 'Token',
      'aesLabel': 'EncodingAESKey',
      'receiveIdLabel': 'CorpID / ReceiveID',
      'receiveIdHint': '智能机器人留空（解密得到的 receiveid 是空串）；只有自建应用才填 CorpID。',
      'hookSecretLabel': '明文 hook 密钥',
      'hookHint': '供 POST /hook 本地联调使用，留空即关闭该入口。',
      'ackLabel': '收到消息先回执',
      'replyUrlLabel': '优先用 response_url 回复',
      'replyUrlHint': '回调里带 response_url 时用它回第一条回答（一次性、1 小时有效），否则用群机器人 Webhook。',
      'autoForwardLabel': '自动转发到 DSH 会话',
      'autoForwardHint': '每条收到的微信消息会创建或复用 DSH 会话，把回答推回微信。会发起模型请求并消耗 token。',
      'autoForwardRisk': '注意：新会话按 profile 默认权限执行（请先在 profile 里确认自己的权限设置），请只在可信群里开启。',
      'autoForwardNeedsListener': '先启用回调监听，自动转发才有消息可处理。',
      'autoForwardNoKey': '未配置群机器人 key：只有带 response_url 的会话能收到回答。',
      'autoForwardUnavailable': '当前 profile 没有 sessionController，自动转发不可用。',
      'workspaceLabel': '会话工作目录',
      'workspaceHint': '留空使用 DSH 默认工作目录。',
      'reuseLabel': '会话复用时长（分钟）',
      'statusTitle': '③ 运行状态',
      'summaryPush': '推送',
      'summaryPushOn': '已配置 key',
      'summaryPushOff': '仅日志',
      'listenerOn': '监听中',
      'listenerOff': '未监听',
      'publicCallback': '企业微信后台填写的回调地址',
      'localCallback': '本地地址（仅本机/隧道后端）',
      'callbackHint': '企业微信要求公网 HTTPS 回调；本地地址只用于隧道或反代的上游。',
      'lastSend': '最近发送',
      'countReceived': '接收',
      'countForwarded': '转发',
      'countReplied': '回复',
      'countSent': '已发送',
      'countFailed': '失败',
      'countRejected': '已拒绝',
      'autoForwardOn': '自动转发：开',
      'autoForwardOff': '自动转发：关',
      'statusWarnings': '需要注意',
      'lastError': '最近错误',
      'inboxTitle': '④ 收件箱',
      'inboxEmpty': '还没有收到微信消息。配置并启用上面的回调监听后，在群里 @ 机器人或私聊机器人即可。',
      'inboxFrom': '来自',
      'chatGroup': '群聊',
      'chatSingle': '单聊',
      'chatHook': '本地 hook',
      'eventsTitle': '⑤ 最近事件',
      'eventsEmpty': '还没有事件。',
      'error': '错误',
      'okLog': '已记录日志',
      'okSent': '已发送',
      'event.listener': '监听',
      'event.verified': 'URL 验证',
      'event.received': '收到消息',
      'event.duplicate': '重复消息',
      'event.rejected': '拒绝请求',
      'event.session': '创建会话',
      'event.forwarded': '转发完成',
      'event.replied': '回复微信',
      'event.sent': '发送消息',
      'event.error': '错误',
      'unsavedHint': '修改后需要点「保存配置」才会生效。状态卡显示的是已保存配置。',
    }

    const en = {
      'nav': 'WeChat bridge',
      'title': 'WeChat bridge',
      'subtitle': 'Push DSH results to an Enterprise WeChat group and receive WeChat messages sent to your robot.',
      'loading': 'Loading configuration…',
      'loadFailed': 'Could not read the plugin state',
      'save': 'Save',
      'saving': 'Saving',
      'saved': 'Saved',
      'savedAndTested': 'Saved and sent a test message',
      'refresh': 'Refresh',
      'saveFailed': 'Save failed',
      'copy': 'Copy',
      'copied': 'Copied',
      'copyFailed': 'Copy failed (clipboard not permitted)',
      'dirty': 'Unsaved changes',
      'none': 'None yet',
      'steps': '1 · Outbound · Enterprise WeChat group robot',
      'pushHint': 'Add a group robot in the group settings, then paste the value after key= in its webhook URL. While empty, messages are only logged locally.',
      'keyLabel': 'Webhook key',
      'keyPlaceholder': 'e.g. 693a91f6-7xxx-4bc4-97a0-0ec2sifa5aaa',
      'showSecrets': 'Show secrets',
      'secretsHint': 'Secrets are stored in plain text in the local data/config.json and are never uploaded.',
      'atLabel': 'Mention mobile numbers',
      'atHint': 'Comma separated. Only the wechat_send tool applies them; automatic replies never mention people.',
      'atAllLabel': 'Mention everyone',
      'testSend': 'Save and send a test message',
      'testing': 'Sending',
      'testOk': 'Test message sent',
      'testLogged': 'No key configured, so the test message was only logged',
      'inboundTitle': '2 · Inbound · Smart robot',
      'inboundHint': 'A group robot can only send. Receiving needs a WeCom smart robot. The long connection is recommended: the robot dials out to WeCom, so no public address is needed; the URL callback mode needs public HTTPS.',
      'modeLabel': 'Receive mode',
      'modeLonglink': 'Long connection (recommended)',
      'modeLonglinkHint': 'No public address; just BotID + Secret. Choose "API mode → long connection" in the WeCom console.',
      'modeCallback': 'URL callback',
      'modeCallbackHint': 'Needs a public HTTPS callback URL (tunnel/reverse proxy plus a registered domain).',
      'botIdLabel': 'BotID',
      'botIdPlaceholder': 'The BotID shown in the robot settings',
      'secretLabel': 'Secret',
      'secretPlaceholder': 'Long-connection secret (not the Token)',
      'wsUrlLabel': 'Endpoint',
      'wsUrlHint': 'Defaults to wss://openws.work.weixin.qq.com; usually unchanged.',
      'qrButton': 'Create the bot by scanning with the WeCom app',
      'qrManualHint': 'Scanning creates the smart robot and fills BotID / Secret automatically; you can also enter them manually below.',
      'qrWaiting': 'Waiting for the phone…',
      'qrWaitingHint': 'The WeCom scan page was opened: scan it with the WeCom app and confirm creation. This page detects the result automatically.',
      'qrOpen': 'Reopen the scan page',
      'qrSuccess': 'BotID and Secret received and saved',
      'qrFailed': 'Scan did not complete',
      'qrExpired': 'The QR code expired, scan again',
      'qrTimeout': 'Timed out waiting for the scan; retry or fill the fields manually',
      'lk.idle': 'not connected',
      'lk.connecting': 'connecting',
      'lk.subscribing': 'verifying credentials',
      'lk.connected': 'connected',
      'lk.reconnecting': 'reconnecting',
      'lk.kicked': 'replaced by a newer connection',
      'lk.error': 'connection failed',
      'lkAttempts': 'Attempts',
      'lkLastEvent': 'Last message',
      'lkBot': 'BotID',
      'lkWs': 'Endpoint',
      'lkHintNoCreds': 'Fill BotID and Secret, enable the listener, and the bridge connects automatically; the status card shows "connected".',
      'warnLonglinkCreds': 'Long-connection mode has no BotID / Secret yet',
      'summaryInbound': 'inbound',
      'summaryLonglink': 'long link',
      'summaryCallback': 'URL callback',
      'enableLabel': 'Enable the callback listener',
      'hostLabel': 'Bind address',
      'hostHint': '127.0.0.1 is the safe default; 0.0.0.0 exposes the port to your network.',
      'portLabel': 'Port',
      'pathLabel': 'Callback path',
      'publicUrlLabel': 'Public callback URL',
      'publicUrlHint': 'The https address your tunnel or reverse proxy serves (for example https://hooks.example.com/wecom). Enter this one in the WeCom console, not the local address.',
      'tokenLabel': 'Token',
      'aesLabel': 'EncodingAESKey',
      'receiveIdLabel': 'CorpID / ReceiveID',
      'receiveIdHint': 'Leave empty for a smart robot (the decrypted receive id is empty); use the CorpID only for a self-built app.',
      'hookSecretLabel': 'Plain hook secret',
      'hookHint': 'Enables POST /hook for local testing. Leave empty to disable it.',
      'ackLabel': 'Acknowledge before processing',
      'replyUrlLabel': 'Prefer response_url for replies',
      'replyUrlHint': 'When a callback carries response_url, answer its first chunk there (one-time, valid for one hour); otherwise the group robot webhook is used.',
      'autoForwardLabel': 'Forward into DSH Sessions',
      'autoForwardHint': 'Each received message creates or reuses a DSH Session and pushes the answer back to WeChat. This runs model requests and uses tokens.',
      'autoForwardRisk': 'Note: new Sessions run under the profile default permission (check your profile permission settings). Enable it only for a trusted group.',
      'autoForwardNeedsListener': 'Enable the callback listener first, otherwise forwarding never has messages to process.',
      'autoForwardNoKey': 'No group robot key: only conversations that carry a response_url can receive the answer.',
      'autoForwardUnavailable': 'This profile has no sessionController, so forwarding is unavailable.',
      'workspaceLabel': 'Session working directory',
      'workspaceHint': 'Empty uses the DSH default workspace.',
      'reuseLabel': 'Session reuse window (minutes)',
      'statusTitle': '3 · Status',
      'summaryPush': 'push',
      'summaryPushOn': 'key set',
      'summaryPushOff': 'log only',
      'listenerOn': 'Listening',
      'listenerOff': 'Not listening',
      'publicCallback': 'Callback URL for the WeCom console',
      'localCallback': 'Local address (tunnel upstream only)',
      'callbackHint': 'WeCom requires a public HTTPS callback; the local address is only the upstream of your tunnel or reverse proxy.',
      'lastSend': 'Last send',
      'countReceived': 'received',
      'countForwarded': 'forwarded',
      'countReplied': 'replied',
      'countSent': 'sent',
      'countFailed': 'failed',
      'countRejected': 'rejected',
      'autoForwardOn': 'Forwarding: on',
      'autoForwardOff': 'Forwarding: off',
      'statusWarnings': 'Needs attention',
      'lastError': 'Last error',
      'inboxTitle': '4 · Inbox',
      'inboxEmpty': 'No WeChat message received yet. Enable the callback listener, then @ the robot in a group or message it directly.',
      'inboxFrom': 'from',
      'chatGroup': 'group',
      'chatSingle': 'direct',
      'chatHook': 'local hook',
      'eventsTitle': '5 · Recent events',
      'eventsEmpty': 'No events yet.',
      'error': 'Error',
      'okLog': 'logged',
      'okSent': 'sent',
      'event.listener': 'listener',
      'event.verified': 'URL verification',
      'event.received': 'message received',
      'event.duplicate': 'duplicate dropped',
      'event.rejected': 'request rejected',
      'event.session': 'session created',
      'event.forwarded': 'forwarded',
      'event.replied': 'reply sent',
      'event.sent': 'message sent',
      'event.error': 'error',
      'unsavedHint': 'Changes take effect only after Save. The status card reflects the saved configuration.',
    }

    const STYLES = [
      '.dshWechatBridge_page{display:flex;flex-direction:column;gap:14px;padding:2px 0 40px;font-size:14px;color:var(--dsw-alias-label-primary)}',
      '.dshWechatBridge_intro{display:flex;flex-direction:column;gap:4px}',
      '.dshWechatBridge_title{font-size:18px;font-weight:600;margin:0}',
      '.dshWechatBridge_subtitle{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_summary{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
      '.dshWechatBridge_card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:16px;display:flex;flex-direction:column;gap:12px}',
      '.dshWechatBridge_cardHead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}',
      '.dshWechatBridge_cardTitle{margin:0;font-size:14px;font-weight:600}',
      '.dshWechatBridge_cardHint{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_row{display:grid;grid-template-columns:minmax(140px,190px) 1fr;gap:12px;align-items:start}',
      '.dshWechatBridge_rowLabel{font-size:13px;color:var(--dsw-alias-label-secondary);padding-top:6px}',
      '.dshWechatBridge_input,.dshWechatBridge_select{box-sizing:border-box;width:100%;padding:7px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;font-family:inherit;outline:none}',
      '.dshWechatBridge_input:focus-visible,.dshWechatBridge_select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dshWechatBridge_inputMeta{margin-top:4px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_tick{display:flex;align-items:center;gap:8px;padding-top:6px;font-size:13px;cursor:pointer;user-select:none}',
      '.dshWechatBridge_tick input{width:15px;height:15px;accent-color:var(--dsw-alias-brand-primary);margin:0}',
      '.dshWechatBridge_tickDisabled{opacity:.55;cursor:default}',
      '.dshWechatBridge_actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dshWechatBridge_button{font:inherit;font-size:13px;padding:7px 14px;border-radius:8px;border:1px solid transparent;cursor:pointer;transition:opacity 120ms ease,background-color 120ms ease}',
      '.dshWechatBridge_button:disabled{opacity:.55;cursor:default}',
      '.dshWechatBridge_buttonPrimary{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.dshWechatBridge_buttonSecondary{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}',
      '.dshWechatBridge_buttonGhost{background:transparent;color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l1)}',
      '.dshWechatBridge_notice{position:sticky;top:0;z-index:2;font-size:12px;line-height:1.5;border-radius:8px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_noticeOk{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.dshWechatBridge_noticeWarn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}',
      '.dshWechatBridge_noticeError{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.dshWechatBridge_badges{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
      '.dshWechatBridge_badge{font-size:12px;line-height:1;padding:6px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.dshWechatBridge_badgeOn{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.dshWechatBridge_badgeOff{color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_badgeWarn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}',
      '.dshWechatBridge_badgeErr{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.dshWechatBridge_urlRow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.dshWechatBridge_urlLabel{flex:1 1 150px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.6;padding:7px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);word-break:break-all;flex:1 1 240px;min-width:0}',
      '.dshWechatBridge_list{display:flex;flex-direction:column;gap:0;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden}',
      '.dshWechatBridge_listRow{display:grid;grid-template-columns:130px 1fr;gap:10px;padding:8px 12px;font-size:13px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dshWechatBridge_listRow:first-child{border-top:none}',
      '.dshWechatBridge_listTime{font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;padding-top:1px}',
      '.dshWechatBridge_listBody{min-width:0;word-break:break-word;line-height:1.5}',
      '.dshWechatBridge_muted{color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.dshWechatBridge_two{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
      '.dshWechatBridge_twoItem{display:flex;flex-direction:column;gap:4px}',
      '.dshWechatBridge_stack{display:flex;flex-direction:column;gap:6px}',
      '.dshWechatBridge_stackLabel{font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_stackHint{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_modes{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
      '.dshWechatBridge_mode{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);cursor:pointer}',
      '.dshWechatBridge_modeActive{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.dshWechatBridge_mode input{margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary);width:15px;height:15px;flex:none}',
      '.dshWechatBridge_modeBody{display:flex;flex-direction:column;gap:3px;min-width:0}',
      '.dshWechatBridge_modeTitle{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dshWechatBridge_modeHint{font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary)}',
      '.dshWechatBridge_qrBox{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}',
      '.dshWechatBridge_link{font-size:12px;color:var(--dsw-alias-brand-primary);text-decoration:underline;word-break:break-all}',
      '@media (max-width:560px){.dshWechatBridge_modes{grid-template-columns:1fr}}',
      '.dshWechatBridge_warnList{display:flex;flex-direction:column;gap:4px}',
      '.dshWechatBridge_footerHint{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '@media (max-width:560px){.dshWechatBridge_row{grid-template-columns:1fr;gap:4px}.dshWechatBridge_rowLabel{padding-top:0}.dshWechatBridge_two{grid-template-columns:1fr}.dshWechatBridge_listRow{grid-template-columns:1fr;gap:2px}}',
    ].join('')

    /** Error carrying a stable code so visible copy stays localizable. */
    class BridgeRequestError extends Error {
      /** @param code stable failure code. @param message host detail. */
      constructor(code, message) {
        super(message === undefined ? code : message)
        this.name = 'BridgeRequestError'
        this.code = code
      }
    }

    /**
     * Call one authenticated plugin route.
     * @param path route path relative to the page origin.
     * @param init fetch options.
     * @returns parsed JSON payload.
     */
    async function request(path, init) {
      const base = typeof document !== 'undefined' && typeof document.baseURI === 'string'
        ? document.baseURI
        : window.location.href
      const url = new URL(path, base)
      let response
      try {
        response = await window.fetch(url, { credentials: 'same-origin', ...init })
      } catch (error) {
        throw new BridgeRequestError('network', error instanceof Error ? error.message : undefined)
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (response.status === 401 || response.status === 403) throw new BridgeRequestError('unauthorized')
      if (!response.ok || payload === null || payload.ok !== true) {
        throw new BridgeRequestError(
          payload !== null && typeof payload.code === 'string' ? payload.code : 'http-' + response.status,
          payload !== null && typeof payload.message === 'string' ? payload.message : undefined,
        )
      }
      return payload
    }

    /** Format one epoch time for the event lists. */
    function formatTime(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      try {
        return new Date(value).toLocaleString(undefined, { hour12: false })
      } catch {
        return new Date(value).toISOString()
      }
    }

    /** Localize one typed plugin event, falling back to its raw type. */
    function eventLabel(t, type) {
      const key = 'event.' + String(type)
      const label = t(key)
      return label === key ? String(type) : label
    }

    /** A labeled form row. */
    function Row(props) {
      return h('label', { className: 'dshWechatBridge_row' },
        h('span', { className: 'dshWechatBridge_rowLabel' }, props.label),
        h('span', null,
          props.children,
          props.hint === undefined ? null : h('span', { className: 'dshWechatBridge_inputMeta' }, props.hint),
        ),
      )
    }

    /** A stacked field for narrow half-width columns. */
    function Stack(props) {
      return h('label', { className: 'dshWechatBridge_stack' },
        h('span', { className: 'dshWechatBridge_stackLabel' }, props.label),
        props.children,
        props.hint === undefined ? null : h('span', { className: 'dshWechatBridge_stackHint' }, props.hint),
      )
    }

    /** A ticked checkbox row. */
    function Tick(props) {
      return h('label', { className: 'dshWechatBridge_tick' + (props.disabled === true ? ' dshWechatBridge_tickDisabled' : '') },
        h('input', {
          type: 'checkbox',
          checked: props.checked === true,
          disabled: props.disabled === true,
          onChange: (event) => props.onChange(event.target.checked),
        }),
        h('span', null, props.label),
      )
    }

    /** A small status badge. */
    function Badge(props) {
      const className = 'dshWechatBridge_badge' + (props.tone === undefined ? '' : ' ' + props.tone)
      return h('span', { className }, props.children)
    }

    /** The settings page: outbound webhook, inbound listener, status and inbox. */
    function WechatBridgePage(props) {
      const t = props.t
      const [snapshot, setSnapshot] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)
      const [loadError, setLoadError] = React.useState(null)
      const [showSecrets, setShowSecrets] = React.useState(false)
      const [qrBusy, setQrBusy] = React.useState(false)
      const [qr, setQr] = React.useState(null)
      const qrPollRef = React.useRef(null)
      const alive = React.useRef(true)
      const draftRef = React.useRef(null)
      const dirtyRef = React.useRef(false)
      const noticeSeq = React.useRef(0)
      draftRef.current = draft

      React.useEffect(() => () => { alive.current = false }, [])

      React.useEffect(() => () => {
        if (qrPollRef.current !== null) {
          window.clearInterval(qrPollRef.current)
          qrPollRef.current = null
        }
      }, [])

      React.useEffect(() => {
        if (notice === null) return undefined
        const timer = window.setTimeout(() => {
          if (alive.current) setNotice(null)
        }, NOTICE_MS)
        return () => { window.clearTimeout(timer) }
      }, [notice])

      const showNotice = (tone, text) => {
        noticeSeq.current += 1
        setNotice({ tone, text, seq: noticeSeq.current })
      }

      const acceptState = (payload) => {
        if (!alive.current) return
        setSnapshot(payload)
        setLoadError(null)
        if (!dirtyRef.current) setDraft(payload.config)
      }

      const load = React.useCallback(() => {
        request(ENDPOINT.state, { method: 'GET' })
          .then(acceptState)
          .catch((error) => {
            if (!alive.current) return
            setLoadError(error instanceof BridgeRequestError ? error.code : 'internal')
          })
      }, [])

      React.useEffect(() => {
        load()
        const timer = window.setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          load()
        }, POLL_MS)
        return () => { window.clearInterval(timer) }
      }, [load])

      const edit = (mutate) => {
        const current = draftRef.current
        if (current === null) return
        const next = JSON.parse(JSON.stringify(current))
        mutate(next)
        dirtyRef.current = true
        setDraft(next)
      }

      const save = () => {
        const current = draftRef.current
        if (current === null || busy !== '') return
        setBusy('save')
        request(ENDPOINT.config, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: current }),
        }).then((payload) => {
          dirtyRef.current = false
          acceptState(payload)
          showNotice('ok', t('saved'))
        }).catch((error) => {
          showNotice('error', t('saveFailed') + '：' + error.message)
        }).finally(() => {
          if (alive.current) setBusy('')
        })
      }

      /**
       * Save the draft first (a test must use the same settings the bridge will
       * actually send with), then ask the host for a test message.
       */
      const sendTest = () => {
        if (busy !== '') return
        const current = draftRef.current
        if (current === null) return
        const dirty = snapshot === null || JSON.stringify(current) !== JSON.stringify(snapshot.config)
        setBusy('test')
        const test = () => request(ENDPOINT.test, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
        const task = dirty
          ? request(ENDPOINT.config, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ config: current }),
          }).then((payload) => {
            dirtyRef.current = false
            acceptState(payload)
            return test()
          })
          : test()
        task.then((payload) => {
          showNotice('ok', dirty ? t('savedAndTested') : (payload.result !== null && typeof payload.result === 'object' && payload.result.mode === 'logged' ? t('testLogged') : t('testOk')))
          load()
        }).catch((error) => {
          showNotice('error', error.message)
        }).finally(() => {
          if (alive.current) setBusy('')
        })
      }

      const copyText = (value, label) => {
        if (typeof value !== 'string' || value === '') return
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') {
          showNotice('warn', t('copyFailed'))
          return
        }
        clipboard.writeText(value).then(() => showNotice('ok', t('copied') + '：' + label)).catch(() => showNotice('warn', t('copyFailed')))
      }

      /** Stop the scan-result polling loop, if one is running. */
      const stopQrPoll = () => {
        if (qrPollRef.current !== null) {
          window.clearInterval(qrPollRef.current)
          qrPollRef.current = null
        }
      }

      /**
       * Start WeCom's scan-to-create flow: open the QR page, then poll the host
       * until the phone confirms and the BotID/Secret are saved.
       */
      const startQrScan = () => {
        if (qrBusy === true) return
        setQrBusy(true)
        stopQrPoll()
        request(ENDPOINT.qr, { method: 'POST' }).then((payload) => {
          if (!alive.current) return
          setQr({ status: 'waiting', pageUrl: payload.pageUrl, startedAt: Date.now() })
          try {
            window.open(payload.pageUrl, '_blank', 'noopener,noreferrer')
          } catch {
            // Pop-up blockers still leave the link visible below.
          }
          const deadline = Date.now() + 5 * 60 * 1000
          qrPollRef.current = window.setInterval(() => {
            if (!alive.current) {
              stopQrPoll()
              return
            }
            if (Date.now() > deadline) {
              stopQrPoll()
              setQr({ status: 'failed', message: t('qrTimeout') })
              showNotice('warn', t('qrTimeout'))
              return
            }
            request(ENDPOINT.qr, { method: 'GET' }).then((state) => {
              if (!alive.current) return
              if (state.status === 'success') {
                stopQrPoll()
                setQr({ status: 'success', botId: state.botId })
                showNotice('ok', t('qrSuccess') + (state.botId === undefined ? '' : '（' + state.botId + '）'))
                load()
              } else if (state.status === 'failed') {
                stopQrPoll()
                setQr({ status: 'failed', message: state.message })
                showNotice('warn', t('qrFailed') + '：' + String(state.message ?? ''))
              } else if (state.status === 'expired') {
                stopQrPoll()
                setQr({ status: 'failed', message: t('qrExpired') })
                showNotice('warn', t('qrExpired'))
              }
            }).catch((error) => {
              stopQrPoll()
              if (!alive.current) return
              setQr({ status: 'failed', message: error.message })
              showNotice('error', error.message)
            })
          }, 2500)
        }).catch((error) => {
          showNotice('error', error.message)
        }).finally(() => {
          if (alive.current) setQrBusy(false)
        })
      }

      if (draft === null) {
        return h('div', { className: 'dshWechatBridge_page' },
          h('p', { className: 'dshWechatBridge_subtitle' }, loadError === null ? t('loading') : t('loadFailed') + '：' + loadError),
          loadError === null ? null : h('button', {
            type: 'button',
            className: 'dshWechatBridge_button dshWechatBridge_buttonSecondary',
            onClick: load,
          }, t('refresh')),
        )
      }

      const runtime = snapshot !== null && snapshot.runtime !== undefined ? snapshot.runtime : {}
      const savedConfig = snapshot !== null && snapshot.config !== undefined ? snapshot.config : draft
      const mode = draft.inbound.mode === 'longlink' ? 'longlink' : 'callback'
      const longlinkDraft = draft.inbound.longlink !== undefined && draft.inbound.longlink !== null
        ? draft.inbound.longlink
        : { botId: '', secret: '', wsUrl: '' }
      const lk = runtime.longlink !== undefined && runtime.longlink !== null ? runtime.longlink : {}
      const lkState = typeof lk.state === 'string' ? lk.state : 'idle'
      const lkBadgeTone = lkState === 'connected'
        ? 'dshWechatBridge_badgeOn'
        : lkState === 'kicked' || lkState === 'error'
          ? 'dshWechatBridge_badgeErr'
          : lkState === 'idle'
            ? 'dshWechatBridge_badgeOff'
            : 'dshWechatBridge_badgeWarn'
      const lkBadgeText = t('lk.' + lkState) === 'lk.' + lkState ? lkState : t('lk.' + lkState)
      const modeOption = (value, label, hint) => h('label', {
        className: 'dshWechatBridge_mode' + (mode === value ? ' dshWechatBridge_modeActive' : ''),
      },
        h('input', {
          type: 'radio',
          name: 'wechat-bridge-inbound-mode',
          checked: mode === value,
          onChange: () => edit((next) => { next.inbound.mode = value }),
        }),
        h('span', { className: 'dshWechatBridge_modeBody' },
          h('span', { className: 'dshWechatBridge_modeTitle' }, label),
          h('span', { className: 'dshWechatBridge_modeHint' }, hint),
        ),
      )
      const listener = runtime.listener !== undefined ? runtime.listener : {}
      const inboundBadge = mode === 'longlink'
        ? h(Badge, { tone: lkBadgeTone }, lkBadgeText)
        : h(Badge, { tone: listener.running === true ? 'dshWechatBridge_badgeOn' : 'dshWechatBridge_badgeOff' },
          listener.running === true ? t('listenerOn') : t('listenerOff'))
      const counters = runtime.counters !== undefined ? runtime.counters : {}
      const inbox = Array.isArray(runtime.inbox) ? runtime.inbox : []
      const events = Array.isArray(runtime.events) ? runtime.events : []
      const serverWarnings = Array.isArray(runtime.warnings) ? runtime.warnings : []
      const dirty = JSON.stringify(draft) !== JSON.stringify(savedConfig)
      const replies = typeof counters.replies === 'number' ? counters.replies : (typeof counters.replied === 'number' ? counters.replied : 0)
      const failedSends = typeof counters.sendFailed === 'number' ? counters.sendFailed : 0
      const lastSend = runtime.lastSend !== undefined && runtime.lastSend !== null ? runtime.lastSend : null
      const secretType = showSecrets ? 'text' : 'password'

      const warnings = [...serverWarnings]
      if (mode === 'longlink' && draft.inbound.enabled === true && (longlinkDraft.botId.trim() === '' || longlinkDraft.secret.trim() === '')) {
        warnings.push(t('warnLonglinkCreds'))
      }
      if (draft.inbound.autoForward === true && draft.inbound.enabled !== true) warnings.push(t('autoForwardNeedsListener'))
      if (mode === 'callback' && draft.inbound.autoForward === true && draft.webhook.key.trim() === '') warnings.push(t('autoForwardNoKey'))
      if (draft.inbound.autoForward === true && runtime.autoForwardAvailable === false) warnings.push(t('autoForwardUnavailable'))
      const uniqueWarnings = warnings.filter((text, index) => warnings.indexOf(text) === index)

      const noticeClass = notice === null
        ? ''
        : notice.tone === 'ok'
          ? ' dshWechatBridge_noticeOk'
          : notice.tone === 'warn'
            ? ' dshWechatBridge_noticeWarn'
            : ' dshWechatBridge_noticeError'

      const publicUrl = runtime.publicUrl !== undefined && runtime.publicUrl !== '' ? runtime.publicUrl : draft.inbound.publicUrl
      const localUrl = runtime.localCallbackUrl !== undefined ? runtime.localCallbackUrl : ''

      return h('div', { className: 'dshWechatBridge_page' },
        h('div', { className: 'dshWechatBridge_intro' },
          h('h2', { className: 'dshWechatBridge_title' }, t('title')),
          h('p', { className: 'dshWechatBridge_subtitle' }, t('subtitle')),
          h('div', { className: 'dshWechatBridge_summary' },
            h(Badge, { tone: savedConfig.webhook.key.trim() === '' ? 'dshWechatBridge_badgeWarn' : 'dshWechatBridge_badgeOn' },
              t('summaryPush') + '：' + (savedConfig.webhook.key.trim() === '' ? t('summaryPushOff') : t('summaryPushOn'))),
            h(Badge, null, t('summaryInbound') + '：' + (savedConfig.inbound.mode === 'longlink' ? t('summaryLonglink') : t('summaryCallback'))),
            inboundBadge,
            h(Badge, { tone: savedConfig.inbound.autoForward === true ? 'dshWechatBridge_badgeOn' : 'dshWechatBridge_badgeOff' },
              savedConfig.inbound.autoForward === true ? t('autoForwardOn') : t('autoForwardOff')),
            dirty ? h(Badge, { tone: 'dshWechatBridge_badgeWarn' }, t('dirty')) : null,
          ),
        ),

        h('div', {
          className: 'dshWechatBridge_notice' + noticeClass,
          role: 'status',
          'aria-live': 'polite',
        }, notice === null ? (dirty ? t('unsavedHint') : '') : notice.text),

        h('section', { className: 'dshWechatBridge_card' },
          h('div', { className: 'dshWechatBridge_cardHead' },
            h('div', null,
              h('h3', { className: 'dshWechatBridge_cardTitle' }, t('steps')),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('pushHint')),
            ),
          ),
          h(Row, { label: t('keyLabel') },
            h('input', {
              className: 'dshWechatBridge_input',
              type: secretType,
              spellCheck: false,
              autoComplete: 'off',
              placeholder: t('keyPlaceholder'),
              value: draft.webhook.key,
              onChange: (event) => edit((next) => { next.webhook.key = event.target.value }),
            }),
          ),
          h(Row, { label: t('atLabel'), hint: t('atHint') },
            h('input', {
              className: 'dshWechatBridge_input',
              type: 'text',
              spellCheck: false,
              value: draft.webhook.defaultAtMobiles.join(','),
              onChange: (event) => edit((next) => {
                next.webhook.defaultAtMobiles = event.target.value
                  .split(',')
                  .map((item) => item.trim())
                  .filter((item) => item !== '')
              }),
            }),
          ),
          h(Tick, {
            label: t('atAllLabel'),
            checked: draft.webhook.defaultAtAll === true,
            onChange: (value) => edit((next) => { next.webhook.defaultAtAll = value }),
          }),
          h('div', { className: 'dshWechatBridge_actions' },
            h('button', {
              type: 'button',
              className: 'dshWechatBridge_button dshWechatBridge_buttonPrimary',
              disabled: busy !== '',
              onClick: sendTest,
            }, busy === 'test' ? t('testing') : t('testSend')),
            h('button', {
              type: 'button',
              className: 'dshWechatBridge_button dshWechatBridge_buttonSecondary',
              disabled: busy !== '' || !dirty,
              onClick: save,
            }, busy === 'save' ? t('saving') : t('save')),
          ),
        ),

        h('section', { className: 'dshWechatBridge_card' },
          h('div', { className: 'dshWechatBridge_cardHead' },
            h('div', null,
              h('h3', { className: 'dshWechatBridge_cardTitle' }, t('inboundTitle')),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('inboundHint')),
            ),
            inboundBadge,
          ),
          h(Tick, {
            label: t('enableLabel'),
            checked: draft.inbound.enabled === true,
            onChange: (value) => edit((next) => { next.inbound.enabled = value }),
          }),
          h('div', { className: 'dshWechatBridge_modes', role: 'radiogroup', 'aria-label': t('modeLabel') },
            modeOption('longlink', t('modeLonglink'), t('modeLonglinkHint')),
            modeOption('callback', t('modeCallback'), t('modeCallbackHint')),
          ),
          mode === 'longlink'
            ? h(React.Fragment, null,
              h('div', { className: 'dshWechatBridge_qrBox' },
                h('div', { className: 'dshWechatBridge_actions' },
                  h('button', {
                    type: 'button',
                    className: 'dshWechatBridge_button dshWechatBridge_buttonPrimary',
                    disabled: qrBusy === true,
                    onClick: startQrScan,
                  }, qrBusy === true ? t('qrWaiting') : t('qrButton')),
                  qr !== null && typeof qr.pageUrl === 'string' ? h('a', {
                    className: 'dshWechatBridge_link',
                    href: qr.pageUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  }, t('qrOpen')) : null,
                ),
                h('p', { className: 'dshWechatBridge_cardHint' }, t('qrManualHint')),
                qr === null ? null : h('p', { className: 'dshWechatBridge_cardHint' },
                  qr.status === 'waiting'
                    ? t('qrWaitingHint')
                    : qr.status === 'success'
                      ? t('qrSuccess') + (qr.botId === undefined ? '' : '（' + qr.botId + '）')
                      : String(qr.message ?? t('qrFailed'))),
              ),
              h(Row, { label: t('botIdLabel') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: 'text',
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: t('botIdPlaceholder'),
                  value: longlinkDraft.botId,
                  onChange: (event) => edit((next) => {
                    next.inbound.longlink = next.inbound.longlink ?? { botId: '', secret: '', wsUrl: '' }
                    next.inbound.longlink.botId = event.target.value
                  }),
                }),
              ),
              h(Row, { label: t('secretLabel') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: secretType,
                  spellCheck: false,
                  autoComplete: 'off',
                  placeholder: t('secretPlaceholder'),
                  value: longlinkDraft.secret,
                  onChange: (event) => edit((next) => {
                    next.inbound.longlink = next.inbound.longlink ?? { botId: '', secret: '', wsUrl: '' }
                    next.inbound.longlink.secret = event.target.value
                  }),
                }),
              ),
              h(Row, { label: t('wsUrlLabel'), hint: t('wsUrlHint') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: 'text',
                  spellCheck: false,
                  value: longlinkDraft.wsUrl,
                  onChange: (event) => edit((next) => {
                    next.inbound.longlink = next.inbound.longlink ?? { botId: '', secret: '', wsUrl: '' }
                    next.inbound.longlink.wsUrl = event.target.value
                  }),
                }),
              ),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('lkHintNoCreds')),
            )
            : h(React.Fragment, null,
              h('div', { className: 'dshWechatBridge_two' },
                h('div', { className: 'dshWechatBridge_twoItem' },
                  h(Stack, { label: t('hostLabel'), hint: t('hostHint') },
                    h('input', {
                      className: 'dshWechatBridge_input',
                      type: 'text',
                      spellCheck: false,
                      value: draft.inbound.host,
                      onChange: (event) => edit((next) => { next.inbound.host = event.target.value }),
                    }),
                  ),
                ),
                h('div', { className: 'dshWechatBridge_twoItem' },
                  h(Stack, { label: t('portLabel') },
                    h('input', {
                      className: 'dshWechatBridge_input',
                      type: 'number',
                      min: 1,
                      max: 65535,
                      value: String(draft.inbound.port ?? ''),
                      onChange: (event) => edit((next) => {
                        next.inbound.port = event.target.value === '' ? '' : Number(event.target.value)
                      }),
                    }),
                  ),
                ),
              ),
              h(Row, { label: t('pathLabel') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: 'text',
                  spellCheck: false,
                  value: draft.inbound.path,
                  onChange: (event) => edit((next) => { next.inbound.path = event.target.value }),
                }),
              ),
              h(Row, { label: t('publicUrlLabel'), hint: t('publicUrlHint') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: 'url',
                  spellCheck: false,
                  placeholder: 'https://hooks.example.com/wecom',
                  value: draft.inbound.publicUrl,
                  onChange: (event) => edit((next) => { next.inbound.publicUrl = event.target.value }),
                }),
              ),
              h(Row, { label: t('tokenLabel') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: secretType,
                  spellCheck: false,
                  autoComplete: 'off',
                  value: draft.inbound.token,
                  onChange: (event) => edit((next) => { next.inbound.token = event.target.value }),
                }),
              ),
              h(Row, { label: t('aesLabel') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: secretType,
                  spellCheck: false,
                  autoComplete: 'off',
                  value: draft.inbound.encodingAESKey,
                  onChange: (event) => edit((next) => { next.inbound.encodingAESKey = event.target.value }),
                }),
              ),
              h(Row, { label: t('receiveIdLabel'), hint: t('receiveIdHint') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: 'text',
                  spellCheck: false,
                  autoComplete: 'off',
                  value: draft.inbound.receiveId,
                  onChange: (event) => edit((next) => { next.inbound.receiveId = event.target.value }),
                }),
              ),
              h(Row, { label: t('hookSecretLabel'), hint: t('hookHint') },
                h('input', {
                  className: 'dshWechatBridge_input',
                  type: secretType,
                  spellCheck: false,
                  autoComplete: 'off',
                  value: draft.inbound.plainHookSecret,
                  onChange: (event) => edit((next) => { next.inbound.plainHookSecret = event.target.value }),
                }),
              ),
            ),
          h(Tick, {
            label: t('showSecrets'),
            checked: showSecrets,
            onChange: (value) => setShowSecrets(value),
          }),
          h('p', { className: 'dshWechatBridge_footerHint' }, t('secretsHint')),
          mode === 'callback'
            ? h(React.Fragment, null,
              h(Tick, {
                label: t('ackLabel'),
                checked: draft.inbound.ackOnReceive === true,
                onChange: (value) => edit((next) => { next.inbound.ackOnReceive = value }),
              }),
              h(Tick, {
                label: t('replyUrlLabel'),
                checked: draft.inbound.replyViaResponseUrl !== false,
                onChange: (value) => edit((next) => { next.inbound.replyViaResponseUrl = value }),
              }),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('replyUrlHint')),
            )
            : null,
          h(Tick, {
            label: t('autoForwardLabel'),
            checked: draft.inbound.autoForward === true,
            disabled: draft.inbound.enabled !== true || runtime.autoForwardAvailable === false,
            onChange: (value) => edit((next) => { next.inbound.autoForward = value }),
          }),
          h('p', { className: 'dshWechatBridge_cardHint' }, t('autoForwardHint')),
          h('p', { className: 'dshWechatBridge_cardHint' }, t('autoForwardRisk')),
          draft.inbound.enabled !== true ? h('p', { className: 'dshWechatBridge_cardHint' }, t('autoForwardNeedsListener')) : null,
          h(Row, { label: t('workspaceLabel'), hint: t('workspaceHint') },
            h('input', {
              className: 'dshWechatBridge_input',
              type: 'text',
              spellCheck: false,
              placeholder: 'C:\\path\\to\\workspace',
              value: draft.inbound.workspacePath,
              onChange: (event) => edit((next) => { next.inbound.workspacePath = event.target.value }),
            }),
          ),
          h(Row, { label: t('reuseLabel') },
            h('input', {
              className: 'dshWechatBridge_input',
              type: 'number',
              min: 1,
              max: 1440,
              value: String(draft.inbound.reuseSessionMinutes ?? ''),
              onChange: (event) => edit((next) => {
                next.inbound.reuseSessionMinutes = event.target.value === '' ? '' : Number(event.target.value)
              }),
            }),
          ),
          uniqueWarnings.length === 0 ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeWarn' },
            h('div', { className: 'dshWechatBridge_warnList' },
              uniqueWarnings.map((text, index) => h('div', { key: String(index) }, '· ' + text)))),
          h('div', { className: 'dshWechatBridge_actions' },
            h('button', {
              type: 'button',
              className: 'dshWechatBridge_button dshWechatBridge_buttonPrimary',
              disabled: busy !== '' || !dirty,
              onClick: save,
            }, busy === 'save' ? t('saving') : t('save')),
            dirty ? h('span', { className: 'dshWechatBridge_muted' }, t('dirty')) : null,
          ),
        ),

        h('section', { className: 'dshWechatBridge_card' },
          h('h3', { className: 'dshWechatBridge_cardTitle' }, t('statusTitle')),
          h('div', { className: 'dshWechatBridge_badges' },
            inboundBadge,
            h(Badge, null, t('countReceived') + ' ' + String(counters.received ?? 0)),
            h(Badge, null, t('countForwarded') + ' ' + String(counters.forwarded ?? 0)),
            h(Badge, null, t('countReplied') + ' ' + String(replies)),
            h(Badge, null, t('countSent') + ' ' + String(counters.sent ?? 0)),
            h(Badge, { tone: failedSends > 0 ? 'dshWechatBridge_badgeErr' : undefined }, t('countFailed') + ' ' + String(failedSends)),
            h(Badge, { tone: (counters.rejected ?? 0) > 0 ? 'dshWechatBridge_badgeWarn' : undefined }, t('countRejected') + ' ' + String(counters.rejected ?? 0)),
          ),
          mode === 'longlink'
            ? h(React.Fragment, null,
              h('div', { className: 'dshWechatBridge_urlRow' },
                h('span', { className: 'dshWechatBridge_urlLabel' }, t('lkBot')),
                h('code', { className: 'dshWechatBridge_code' }, lk.botId === undefined || lk.botId === '' ? '—' : String(lk.botId)),
              ),
              h('div', { className: 'dshWechatBridge_urlRow' },
                h('span', { className: 'dshWechatBridge_urlLabel' }, t('lkWs')),
                h('code', { className: 'dshWechatBridge_code' }, lk.wsUrl === undefined || lk.wsUrl === '' ? '—' : String(lk.wsUrl)),
              ),
              h('p', { className: 'dshWechatBridge_cardHint' },
                t('lkAttempts') + '：' + String(lk.attempts ?? 0) + ' · ' + t('lkLastEvent') + '：' + (typeof lk.lastEventAt === 'number' ? formatTime(lk.lastEventAt) : t('none'))),
              lk.lastError === undefined || lk.lastError === null || lk.lastError === '' ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeError' },
                t('error') + '：' + String(lk.lastError)),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('lkHintNoCreds')),
            )
            : h(React.Fragment, null,
              h('div', { className: 'dshWechatBridge_urlRow' },
                h('span', { className: 'dshWechatBridge_urlLabel' }, t('publicCallback')),
                h('code', { className: 'dshWechatBridge_code' }, publicUrl === '' ? '—' : publicUrl),
                h('button', {
                  type: 'button',
                  className: 'dshWechatBridge_button dshWechatBridge_buttonSecondary',
                  disabled: publicUrl === '',
                  onClick: () => copyText(publicUrl, t('publicCallback')),
                }, t('copy')),
              ),
              h('div', { className: 'dshWechatBridge_urlRow' },
                h('span', { className: 'dshWechatBridge_urlLabel' }, t('localCallback')),
                h('code', { className: 'dshWechatBridge_code' }, localUrl === '' ? '—' : localUrl),
                h('button', {
                  type: 'button',
                  className: 'dshWechatBridge_button dshWechatBridge_buttonGhost',
                  disabled: localUrl === '',
                  onClick: () => copyText(localUrl, t('localCallback')),
                }, t('copy')),
              ),
              h('p', { className: 'dshWechatBridge_cardHint' }, t('callbackHint')),
              listener.error === null || listener.error === undefined ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeError' },
                t('error') + '：' + String(listener.error)),
              listener.warning === null || listener.warning === undefined ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeWarn' }, String(listener.warning)),
            ),
          h('p', { className: 'dshWechatBridge_cardHint' },
            t('lastSend') + '：' + (lastSend === null
              ? t('none')
              : formatTime(lastSend.time) + ' · ' + (lastSend.mode === 'logged'
                ? t('okLog')
                : lastSend.ok === false
                  ? t('countFailed') + (typeof lastSend.errcode === 'number' ? '（errcode ' + lastSend.errcode + '）' : '') + (typeof lastSend.errmsg === 'string' && lastSend.errmsg !== '' ? ' · ' + lastSend.errmsg : '')
                  : t('okSent'))),
          ),
          runtime.lastError === undefined || runtime.lastError === null ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeError' },
            t('lastError') + '：' + String(runtime.lastError.where ?? '') + ' · ' + String(runtime.lastError.message ?? '')),
          uniqueWarnings.length === 0 ? null : h('div', { className: 'dshWechatBridge_notice dshWechatBridge_noticeWarn' },
            h('div', { className: 'dshWechatBridge_muted', style: { marginBottom: '4px' } }, t('statusWarnings')),
            h('div', { className: 'dshWechatBridge_warnList' },
              uniqueWarnings.map((text, index) => h('div', { key: String(index) }, '· ' + text)))),
        ),

        h('section', { className: 'dshWechatBridge_card' },
          h('div', { className: 'dshWechatBridge_cardHead' },
            h('h3', { className: 'dshWechatBridge_cardTitle' }, t('inboxTitle')),
            h('button', {
              type: 'button',
              className: 'dshWechatBridge_button dshWechatBridge_buttonGhost',
              onClick: load,
            }, t('refresh')),
          ),
          inbox.length === 0
            ? h('p', { className: 'dshWechatBridge_cardHint' }, t('inboxEmpty'))
            : h('div', { className: 'dshWechatBridge_list' },
              inbox.slice(0, 20).map((item, index) => h('div', { className: 'dshWechatBridge_listRow', key: String(index) },
                h('div', { className: 'dshWechatBridge_listTime' }, formatTime(item.receivedAt)),
                h('div', { className: 'dshWechatBridge_listBody' },
                  h('span', { className: 'dshWechatBridge_muted' },
                    t('inboxFrom') + ' ' + (item.from || '—') + ' · ' + (item.chatType === 'group' ? t('chatGroup') : item.chatType === 'single' ? t('chatSingle') : item.source === 'hook' ? t('chatHook') : t('chatSingle')) + ' · '),
                  String(item.content ?? ''),
                ),
              )),
            ),
        ),

        h('section', { className: 'dshWechatBridge_card' },
          h('h3', { className: 'dshWechatBridge_cardTitle' }, t('eventsTitle')),
          events.length === 0
            ? h('p', { className: 'dshWechatBridge_cardHint' }, t('eventsEmpty'))
            : h('div', { className: 'dshWechatBridge_list' },
              events.slice(0, 15).map((item, index) => h('div', { className: 'dshWechatBridge_listRow', key: String(index) },
                h('div', { className: 'dshWechatBridge_listTime' }, formatTime(item.time)),
                h('div', { className: 'dshWechatBridge_listBody' },
                  eventLabel(t, item.type),
                  item.type === 'error' && item.detail !== undefined && typeof item.detail.message === 'string'
                    ? '：' + item.detail.message
                    : item.type === 'rejected' && item.detail !== undefined && typeof item.detail.reason === 'string'
                      ? '：' + item.detail.reason
                      : '',
                ),
              )),
            ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {}
          const existing = document.querySelector('style[data-plugin-css=' + JSON.stringify(STYLE_TAG_ID) + ']')
          if (existing !== null) return () => {}
          const tag = document.createElement('style')
          tag.dataset.plugin = PACKAGE_ID
          tag.dataset.pluginCss = STYLE_TAG_ID
          tag.textContent = STYLES
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'wechat-bridge: styles')

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'wechat-bridge: dictionaries')

        const t = ctx.locale.bind(NS)

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'wechat-bridge',
          order: 30,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t }),
        }, WechatBridgePage))
      },
    }
  },
})
