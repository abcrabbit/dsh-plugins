// Client half of the @local/dsh-plugin-deepseek-usage bundle: a sidebar-foot
// "Balance/Token" entry plus the global "Balance / Token" main panel page.
// Hand-written browser module (no build step); `react` is the only importable
// specifier. All copy goes through the 'deepseek-usage' locale namespace.
window.__ModuleLoader__.load({
  // The same client half is installed either from the workspace bundle
  // (`@local/...`) or from a carried copy (`dsh-plugin-...`); the Loader keys
  // modules by the installed package name, so resolve the boot-graph id.
  id: (() => {
    // The profile installs the carried copy under the npm-style name; keep the
    // workspace alias as the secondary candidate and as the boot-graph fallback
    // order (an unavailable graph must default to the name this copy installs as).
    const candidates = ['dsh-plugin-deepseek-usage', '@local/dsh-plugin-deepseek-usage']
    try {
      const boot = window.__DSH_BOOT__
      const entries = boot !== null && typeof boot === 'object' ? boot.entries : null
      const ids = Array.isArray(entries)
        ? entries.map((entry) => entry !== null && typeof entry === 'object' && typeof entry.id === 'string' ? entry.id : null)
        : entries !== null && typeof entries === 'object'
          ? Object.keys(entries)
          : []
      for (const candidate of candidates) if (ids.indexOf(candidate) !== -1) return candidate
      const suffix = ids.find((id) => typeof id === 'string' && (id === 'dsh-plugin-deepseek-usage' || id.endsWith('/dsh-plugin-deepseek-usage')))
      if (suffix !== undefined) return suffix
    } catch (error) {
      void error
    }
    return candidates[0]
  })(),
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useMemo, useRef, useEffect, useLayoutEffect } = React

    /** Locale namespace owned by this plugin (also its dictionary id). */
    const NS = 'deepseek-usage'
    /** Key of the global main-panel cell this plugin occupies. */
    const PANEL_ID = 'deepseek-usage'
    /** Same-origin Host routes implemented by the Node half of the bundle. */
    const ROUTES = {
      status: '/deepseek-usage/v1/status',
      overview: '/deepseek-usage/v1/overview',
      localUsage: '/deepseek-usage/v1/local-usage',
      glmUsage: '/deepseek-usage/v1/glm-usage',
      refresh: '/deepseek-usage/v1/refresh',
    }
    /** First-sync poll cadence and ceiling (1.5s x 200 is about five minutes). */
    const SYNC_POLL_MS = 1500
    const SYNC_POLL_MAX = 200
    /** Provider balances refresh about every four hours. */
    const BALANCES_AUTO_REFRESH_MS = 4 * 60 * 60 * 1000
    /** UncensoredLLM prepaid balance (USD) below which the entry warns. */
    const ULM_LOW_BALANCE_USD = 2
    /** Platform model row naming tool/function-call fees. */
    const MODEL_TOOL = 'tool'
    /** Time-range presets; order is the select order. */
    const PRESETS = [
      { id: 'all', labelKey: 'preset.all' },
      { id: '7d', labelKey: 'preset.7d' },
      { id: '30d', labelKey: 'preset.30d' },
      { id: 'this-month', labelKey: 'preset.thisMonth' },
      { id: 'last-month', labelKey: 'preset.lastMonth' },
      { id: 'custom', labelKey: 'preset.custom' },
    ]
    /** Stable test hooks for automated verification of the panel. */
    const TID = {
      root: 'usage-root',
      back: 'usage-back',
      refresh: 'usage-refresh',
      preset: 'usage-preset',
      rangeFrom: 'usage-range-from',
      rangeTo: 'usage-range-to',
      applyRange: 'usage-apply-range',
      keySelect: 'usage-key-select',
      modelSelect: 'usage-model-select',
      summary: 'usage-summary',
      chart: 'usage-chart',
      keyTable: 'usage-key-table',
      modelTable: 'usage-model-table',
      dailyTable: 'usage-daily-table',
    }

    /**
     * Visible copy. Simplified Chinese is the key-set source of truth; the
     * English dictionary carries the exact same keys. The same dictionaries
     * are mirrored into locale/zh.json and locale/en.json for Plugin Manager
     * display metadata; the Host never reads UI keys from those files.
     */
    const ZH = {
      "footer.label": "余额/Token",
      "footer.aria": "DeepSeek 与 UncensoredLLM 余额",
      "footer.hint": "查看 DeepSeek 与 UncensoredLLM 余额和用量（约每 4 小时自动刷新）",
      "footer.ds": "DS",
      "footer.ulm": "uLlm",
      "footer.loading": "…",
      "footer.balancesHint": "DeepSeek {ds} · UncensoredLLM {ulm}（约每 4 小时自动刷新）",
      "panel.title": "余额 / Token",
      "back": "返回会话",
      "refresh": "刷新",
      "refreshing": "同步中…",
      "loading": "加载中…",
      "syncing.title": "正在同步 DeepSeek 用量",
      "syncing.hint": "首次全量同步可能需要一点时间，完成后会自动加载。",
      "signedOut.title": "尚未登录 DeepSeek 开放平台",
      "signedOut.hint": "请先在左下角头像菜单登录 DeepSeek 开放平台账号",
      "signedOut.recheck": "重新检查",
      "account.signedInAs": "已登录：{name}",
      "account.generic": "已登录 DeepSeek 账户",
      "updatedAt": "最近同步：{time}",
      "time.never": "尚未同步",
      "status.stalePrefix": "最近一次同步未完成：{message}",
      "error.title": "加载失败",
      "error.retry": "重试",
      "error.signedOut": "登录状态已失效，请重新登录 DeepSeek 开放平台账号",
      "error.notReady": "数据尚未就绪，请稍后重试",
      "error.noData": "暂无用量数据",
      "error.unauthorized": "当前页面无权访问本地用量服务",
      "error.network": "无法连接到本地用量服务",
      "error.internal": "用量服务内部错误，请重试",
      "error.syncTimeout": "同步超时，请稍后重试",
      "error.unknown": "未知错误，请重试",
      "error.rangeRequired": "请选择开始日期和结束日期",
      "error.range": "开始日期不能晚于结束日期",
      "card.balance": "DeepSeek 余额",
      "card.bonus": "赠送余额 {amount}",
      "card.balanceUnavailable": "余额暂不可用",
      "card.ulmBalance": "UncensoredLLM 余额",
      "card.ulmSub": "约每 4 小时自动刷新 · {time}",
      "card.ulmUnavailable": "余额暂不可用",
      "card.ulmPending": "正在同步 UncensoredLLM 余额…",
      "card.ulmLow": "余额偏低，请及时充值",
      "balance.providersNote": "余额与累计消费：DeepSeek 平台账单，GLM / Kimi / MiniMax 平台 API 或网页快照，UncensoredLLM 仅余额；Token 与调用次数：DeepSeek 来自开放平台账单，GLM 来自费用账单导出，其余来自 DSH 本机会话日志。",
      "local.title": "UncensoredLLM Token 用量（本机记录）",
      "local.hint": "来自 DSH 本机会话日志，按 UTC 日统计；与中转账单可能有差异",
      "local.sessions": "{count} 个会话",
      "chart.dsCost": "DeepSeek 消费",
      "chart.costUnavailable": "本地记录无金额",
      "combined.title": "Token 用量总览（全部平台）",
      "combined.hint": "全部平台 + 本机其他模型；随下方时间范围联动；无数据源显示 — 且不计入合计",
      "combined.totalTokens": "合计 Token",
      "combined.totalRequests": "合计调用次数",
      "combined.deepseek": "DeepSeek",
      "combined.uncensored": "UncensoredLLM",
      "combined.legend": "柱状图自下而上：DeepSeek、各平台本机用量、本机其他模型",
      "provider.deepseek": "DeepSeek",
      "provider.deepseekHint": "来自 DeepSeek 开放平台账单",
      "provider.uncensored": "UncensoredLLM",
      "provider.uncensoredHint": "来自 DSH 本机会话日志，可能少于中转账单",
      "column.input": "输入 Token",
      "column.output": "输出 Token",
      "column.cache": "缓存命中 Token",
      "card.totalCost": "累计消费",
      "card.totalTokens": "累计 Token",
      "card.totalRequests": "累计调用次数",
      "wallet.paid": "现金消费 {amount}",
      "wallet.granted": "赠送消费 {amount}",
      "filter.range": "时间范围",
      "filter.key": "API Key",
      "filter.model": "模型",
      "filter.from": "开始日期",
      "filter.to": "结束日期",
      "filter.apply": "应用",
      "filter.all": "全部",
      "filter.utcHint": "按 UTC 日统计",
      "filter.sinceFirst": "自 {date}（UTC）起累计",
      "preset.all": "全部",
      "preset.7d": "近 7 天",
      "preset.30d": "近 30 天",
      "preset.thisMonth": "本月",
      "preset.lastMonth": "上月",
      "preset.custom": "自定义",
      "summary.tokens": "Token",
      "summary.cost": "消费",
      "summary.requests": "调用",
      "summary.period": "统计区间",
      "summary.allTime": "全部历史",
      "unit.times": "{value} 次",
      "chart.title": "每日 Token",
      "chart.empty": "所选范围内暂无数据",
      "chart.dayHint": "{date}：{tokens} tokens",
      "table.byKey": "按 API Key",
      "table.byModel": "按模型",
      "table.byDay": "按日明细",
      "column.key": "API Key",
      "column.model": "模型",
      "column.date": "日期",
      "column.tokens": "Token",
      "column.cost": "金额",
      "column.requests": "调用次数",
      "table.empty": "暂无数据",
      "model.tool": "工具调用",
      "provider.glm": "GLM",
      "provider.minimax": "MiniMax",
      "provider.kimi": "Kimi",
      "card.dsBalance": "DeepSeek 余额",
      "card.glmBalance": "GLM 余额",
      "card.minimaxBalance": "MiniMax 余额",
      "card.kimiBalance": "Kimi 余额",
      "card.availableBalance": "可用余额",
      "card.totalSpendSub": "累计消费 {value}",
      "card.cashSub": "现金余额 {value}",
      "local.balanceHint": "余额 {value}",
      "local.totalSpendHint": "累计消费 {value}",
      "local.webSource": "余额来自平台网页",
      "local.localSource": "用量来自本机会话",
      "local.noData": "本机暂无该平台直连调用记录",
      "local.noDataPlatform": "平台账单不提供 Token/调用明细",
      "local.apiSource": "余额来自平台 API",
      "local.platformNoTokens": "平台不提供 Token/调用明细",
      "local.glmBillSource": "Token/调用来自 GLM 费用账单导出",
      "local.glmBillCoverage": "账单月份 {months}",
      "local.glmBillUntil": "明细截至 {date}",
      "local.otherTitle": "本机其他模型（未匹配平台）",
      "local.otherHint": "来自本机会话日志；未归入上述平台的自建 / 本地路由",
      "card.dsSub": "累计消费 {spend} · 赠送余额 {bonus}",
      "card.spendUnavailable": "累计消费 —（{reason}）",
      "card.spendReason.ulm": "中转站仅提供余额",
      "card.spendReason.minimax": "平台仅提供区间账单",
      "card.spendReason.generic": "平台未提供",
      "card.spend30dSub": "近30天消费 {value}",
      "combined.other": "本机其他模型",
      "combined.unknown": "未接入 Token/调用数据的平台（本机无直连记录）显示 —，不计入合计。",
      "combined.cell": "{tokens} Token · {calls} 次",
      "combined.colName": "平台 / 模型",
      "combined.colSource": "数据来源",
      "combined.total": "合计",
      "combined.totalHint": "有数据源的行合计",
      "combined.source.bill": "平台账单",
      "combined.source.local": "本机会话",
      "combined.source.billExport": "费用账单导出",
      "combined.source.unavailable": "平台不提供，本机无记录",
      "combined.unknownShort": "部分平台无 Token/调用数据",
      "combined.dayEmpty": "当日无调用记录",
      "column.otherTokens": "不区分",
      "data.rulesNote": "无数据源的项显示「—」且不计入合计；GLM 模型经 UncensoredLLM 中转时计入 UncensoredLLM；GLM 费用账单中计价类型为「不区分输入输出」的 Token 单列在「不区分」列；MiniMax 平台仅提供区间账单，不提供账户累计值。"
    }
    const EN = {
      "footer.label": "Balance/Token",
      "footer.aria": "DeepSeek and UncensoredLLM balances",
      "footer.hint": "View DeepSeek and UncensoredLLM balances and usage (auto-refreshes about every 4 hours)",
      "footer.ds": "DS",
      "footer.ulm": "uLlm",
      "footer.loading": "…",
      "footer.balancesHint": "DeepSeek {ds} · UncensoredLLM {ulm} (auto-refreshes about every 4 hours)",
      "panel.title": "Balance / Token",
      "back": "Back to conversation",
      "refresh": "Refresh",
      "refreshing": "Syncing…",
      "loading": "Loading…",
      "syncing.title": "Syncing DeepSeek usage",
      "syncing.hint": "The first full sync can take a moment; the panel loads automatically when it finishes.",
      "signedOut.title": "Not signed in to the DeepSeek platform",
      "signedOut.hint": "Sign in to your DeepSeek platform account from the avatar menu at the bottom left first.",
      "signedOut.recheck": "Check again",
      "account.signedInAs": "Signed in as {name}",
      "account.generic": "Signed in to a DeepSeek account",
      "updatedAt": "Last synced: {time}",
      "time.never": "Not synced yet",
      "status.stalePrefix": "The last sync did not finish: {message}",
      "error.title": "Something went wrong",
      "error.retry": "Try again",
      "error.signedOut": "The sign-in expired. Sign in to the DeepSeek platform account again.",
      "error.notReady": "The usage data is not ready yet. Try again shortly.",
      "error.noData": "No usage data is available",
      "error.unauthorized": "This page is not allowed to use the local usage service",
      "error.network": "Could not reach the local usage service",
      "error.internal": "The usage service failed. Try again.",
      "error.syncTimeout": "The sync timed out. Try again later.",
      "error.unknown": "Unknown error. Try again.",
      "error.rangeRequired": "Choose both a start date and an end date",
      "error.range": "The start date cannot be after the end date",
      "card.balance": "DeepSeek balance",
      "card.bonus": "Granted balance {amount}",
      "card.balanceUnavailable": "Balance unavailable",
      "card.ulmBalance": "UncensoredLLM balance",
      "card.ulmSub": "Auto-refreshes about every 4 hours · {time}",
      "card.ulmUnavailable": "Balance unavailable",
      "card.ulmPending": "Syncing UncensoredLLM balance…",
      "card.ulmLow": "Low balance — top up soon",
      "balance.providersNote": "Balances and total spend come from platform bills/APIs or web snapshots; token and call counts come from the DeepSeek platform bill for DeepSeek, the GLM expense-bill export for GLM, and DSH local Session logs for the rest.",
      "local.title": "UncensoredLLM token usage (local records)",
      "local.hint": "Folded from DSH local Session logs and counted by UTC day; may differ from the relay bill",
      "local.sessions": "{count} sessions",
      "chart.dsCost": "DeepSeek spend",
      "chart.costUnavailable": "No amount in local records",
      "combined.title": "Token usage overview (all providers)",
      "combined.hint": "All providers plus other local models; follows the date range below; missing sources show — and are excluded from totals",
      "combined.totalTokens": "Total tokens",
      "combined.totalRequests": "Total requests",
      "combined.deepseek": "DeepSeek",
      "combined.uncensored": "UncensoredLLM",
      "combined.legend": "Bars stacked bottom-up: DeepSeek, local usage per platform, other local models",
      "provider.deepseek": "DeepSeek",
      "provider.deepseekHint": "From the DeepSeek platform bill",
      "provider.uncensored": "UncensoredLLM",
      "provider.uncensoredHint": "From DSH local Session logs; may be lower than the relay bill",
      "column.input": "Input tokens",
      "column.output": "Output tokens",
      "column.cache": "Cache-hit tokens",
      "card.totalCost": "Total spend",
      "card.totalTokens": "Total tokens",
      "card.totalRequests": "Total requests",
      "wallet.paid": "Paid spend {amount}",
      "wallet.granted": "Granted spend {amount}",
      "filter.range": "Date range",
      "filter.key": "API key",
      "filter.model": "Model",
      "filter.from": "Start date",
      "filter.to": "End date",
      "filter.apply": "Apply",
      "filter.all": "All",
      "filter.utcHint": "Counted by UTC day",
      "filter.sinceFirst": "Since {date} (UTC)",
      "preset.all": "All",
      "preset.7d": "Last 7 days",
      "preset.30d": "Last 30 days",
      "preset.thisMonth": "This month",
      "preset.lastMonth": "Last month",
      "preset.custom": "Custom",
      "summary.tokens": "Tokens",
      "summary.cost": "Spend",
      "summary.requests": "Requests",
      "summary.period": "Period",
      "summary.allTime": "All history",
      "unit.times": "{value}",
      "chart.title": "Daily tokens",
      "chart.empty": "No data in the selected range",
      "chart.dayHint": "{date}: {tokens} tokens",
      "table.byKey": "By API key",
      "table.byModel": "By model",
      "table.byDay": "Daily breakdown",
      "column.key": "API key",
      "column.model": "Model",
      "column.date": "Date",
      "column.tokens": "Tokens",
      "column.cost": "Cost",
      "column.requests": "Requests",
      "table.empty": "No data",
      "model.tool": "Tool calls",
      "provider.glm": "GLM",
      "provider.minimax": "MiniMax",
      "provider.kimi": "Kimi",
      "card.dsBalance": "DeepSeek balance",
      "card.glmBalance": "GLM balance",
      "card.minimaxBalance": "MiniMax balance",
      "card.kimiBalance": "Kimi balance",
      "card.availableBalance": "Available balance",
      "card.totalSpendSub": "Total spend {value}",
      "card.cashSub": "Cash {value}",
      "local.balanceHint": "Balance {value}",
      "local.totalSpendHint": "Total spend {value}",
      "local.webSource": "Balance from the platform console",
      "local.localSource": "Usage from local Sessions",
      "local.noData": "No direct calls for this provider in local Sessions",
      "local.noDataPlatform": "The platform bill provides no token/call details",
      "local.apiSource": "Balance from the provider API",
      "local.platformNoTokens": "The platform provides no token/call details",
      "local.glmBillSource": "Tokens/calls from the GLM expense-bill export",
      "local.glmBillCoverage": "Bill months {months}",
      "local.glmBillUntil": "Details through {date}",
      "local.otherTitle": "Other local models (not matched to a provider)",
      "local.otherHint": "From local Session logs; self-hosted / local routes not matched to the providers above",
      "card.dsSub": "Total spend {spend} · Granted balance {bonus}",
      "card.spendUnavailable": "Total spend — ({reason})",
      "card.spendReason.ulm": "relay only reports balance",
      "card.spendReason.minimax": "console only offers range bills",
      "card.spendReason.generic": "not provided by the platform",
      "card.spend30dSub": "Last 30 days {value}",
      "combined.other": "Other local models",
      "combined.unknown": "Providers without token/call data (and no local direct calls) show — and are excluded from totals.",
      "combined.cell": "{tokens} tokens · {calls} calls",
      "combined.colName": "Provider / model",
      "combined.colSource": "Source",
      "combined.total": "Total",
      "combined.totalHint": "Rows with data",
      "combined.source.bill": "Platform bill",
      "combined.source.local": "Local Sessions",
      "combined.source.billExport": "Expense-bill export",
      "combined.source.unavailable": "Not provided; no local records",
      "combined.unknownShort": "Some providers provide no token/call data",
      "combined.dayEmpty": "No usage on this day",
      "column.otherTokens": "Unspecified",
      "data.rulesNote": "Missing sources show — and are excluded from totals; GLM models routed through UncensoredLLM count under UncensoredLLM; GLM tokens billed as 不区分输入输出 (unified input/output) appear in the Unspecified column; the MiniMax console only offers range bills, not an account lifetime total."
    }

    /** Theme tokens used by this panel (no literal colors in UI chrome). */
    const TOKENS = {
      label: 'var(--dsw-alias-label-primary)',
      label2: 'var(--dsw-alias-label-secondary)',
      label3: 'var(--dsw-alias-label-tertiary)',
      surface: 'var(--dsw-alias-bg-layer-1)',
      cardFill: 'var(--dsw-alias-settings-card-fill)',
      cardStroke: 'var(--dsw-alias-settings-card-stroke)',
      stroke: 'var(--dsw-alias-border-l3)',
      hover: 'var(--dsw-alias-interactive-bg-hover)',
      sidebarFill: 'var(--dsw-specific-sidebar-fill)',
      brand: 'var(--dsw-alias-brand-primary)',
      danger: 'var(--dsw-alias-state-error-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      // Provider accents (their own brand hues, tuned for both themes).
      dsAccent: '#4D6BFE',
      dsAccentSoft: 'rgba(77, 107, 254, 0.14)',
      dsAccentFaint: 'rgba(77, 107, 254, 0.07)',
      dsAccentStroke: 'rgba(77, 107, 254, 0.42)',
      ulmAccent: '#E39A2D',
      ulmAccentSoft: 'rgba(227, 154, 45, 0.18)',
      ulmAccentFaint: 'rgba(227, 154, 45, 0.09)',
      ulmAccentStroke: 'rgba(227, 154, 45, 0.48)',
      glmAccent: '#12A594',
      glmAccentFaint: 'rgba(18, 165, 148, 0.10)',
      glmAccentStroke: 'rgba(18, 165, 148, 0.45)',
      minimaxAccent: '#F45D48',
      minimaxAccentFaint: 'rgba(244, 93, 72, 0.10)',
      minimaxAccentStroke: 'rgba(244, 93, 72, 0.45)',
      kimiAccent: '#6C5CE7',
      kimiAccentFaint: 'rgba(108, 92, 231, 0.10)',
      kimiAccentStroke: 'rgba(108, 92, 231, 0.45)',
      otherAccent: '#8C96A8',
    }

    /** Provider registry shared by the footer strip, cards and usage sections. */
    const PROVIDERS = [
      { id: 'deepseek', short: 'DS', labelKey: 'provider.deepseek', cardLabelKey: 'card.dsBalance', accent: TOKENS.dsAccent, faint: TOKENS.dsAccentFaint, stroke: TOKENS.dsAccentStroke },
      { id: 'ulm', short: 'uLlm', labelKey: 'provider.uncensored', cardLabelKey: 'card.ulmBalance', accent: TOKENS.ulmAccent, faint: TOKENS.ulmAccentFaint, stroke: TOKENS.ulmAccentStroke },
      { id: 'glm', short: 'GLM', labelKey: 'provider.glm', cardLabelKey: 'card.glmBalance', accent: TOKENS.glmAccent, faint: TOKENS.glmAccentFaint, stroke: TOKENS.glmAccentStroke },
      { id: 'minimax', short: 'MM', labelKey: 'provider.minimax', cardLabelKey: 'card.minimaxBalance', accent: TOKENS.minimaxAccent, faint: TOKENS.minimaxAccentFaint, stroke: TOKENS.minimaxAccentStroke },
      { id: 'kimi', short: 'Kimi', labelKey: 'provider.kimi', cardLabelKey: 'card.kimiBalance', accent: TOKENS.kimiAccent, faint: TOKENS.kimiAccentFaint, stroke: TOKENS.kimiAccentStroke },
    ]

    /** Number/cost/date formatting shared by every table and card. */
    const integerFormat = (() => {
      try {
        return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
      } catch (error) {
        return null
      }
    })()
    function formatInteger(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      return integerFormat === null ? String(Math.round(number)) : integerFormat.format(number)
    }
    /** Trim to at most four decimals, then drop trailing zeros: 224.4400 -> 224.44. */
    function formatCost(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      const text = number.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
      return text === '-0' ? '0' : text
    }
    function currencySymbol(code) {
      if (code === 'USD') return '$'
      if (code === 'CNY' || code === 'RMB') return '¥'
      return code ? code + ' ' : '¥'
    }
    function formatMoney(value, code) {
      return currencySymbol(code) + formatCost(value)
    }
    /** Balance strings keep the Host's two-decimal form (¥0.00 stays ¥0.00). */
    function formatBalance(value, code) {
      const symbol = currencySymbol(code)
      if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return symbol + value.trim()
      const number = Number(value)
      return Number.isFinite(number) ? symbol + formatCost(number) : '—'
    }
    /** Prepaid USD credit is shown with exactly two decimals: $25.64. */
    function formatUsd(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '—'
      try {
        return '$' + new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(number)
      } catch (error) {
        return '$' + number.toFixed(2)
      }
    }
    /** Prepaid CNY balances are shown with exactly two decimals. */
    function formatMoney2(value, code) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '—'
      return currencySymbol(code) + number.toFixed(2)
    }
    function formatDateTime(timestamp) {
      if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null
      try {
        return new Date(timestamp).toLocaleString()
      } catch (error) {
        return null
      }
    }

    /**
     * All Host buckets are UTC days; presets therefore use the UTC calendar.
     * Custom ranges are passed through verbatim (no maximum span).
     */
    function utcDate(date) {
      return date.toISOString().slice(0, 10)
    }
    function utcToday() {
      return utcDate(new Date())
    }
    function addUtcDays(isoDate, delta) {
      const date = new Date(isoDate + 'T00:00:00Z')
      date.setUTCDate(date.getUTCDate() + delta)
      return utcDate(date)
    }
    function utcMonthFirst(isoDate) {
      return isoDate.slice(0, 8) + '01'
    }
    function previousUtcMonth(isoDate) {
      const today = new Date(isoDate + 'T00:00:00Z')
      const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
      const last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0))
      return { from: utcDate(first), to: utcDate(last) }
    }
    /** @returns {{from?: string, to?: string}} empty object means all history. */
    function rangeForPreset(preset, customFrom, customTo) {
      const today = utcToday()
      if (preset === '7d') return { from: addUtcDays(today, -6), to: today }
      if (preset === '30d') return { from: addUtcDays(today, -29), to: today }
      if (preset === 'this-month') return { from: utcMonthFirst(today), to: today }
      if (preset === 'last-month') return previousUtcMonth(today)
      if (preset === 'custom' && customFrom && customTo) return { from: customFrom, to: customTo }
      return {}
    }

    /** Stable error codes: the Host answers `{ok:false,code,message}`. */
    class UsageRequestError extends Error {
      constructor(code, message) {
        super(message === undefined ? code : message)
        this.name = 'UsageRequestError'
        this.code = code
      }
    }
    const ERROR_KEYS = {
      signed_out: 'error.signedOut',
      not_ready: 'error.notReady',
      no_data: 'error.noData',
      unauthorized: 'error.unauthorized',
      network: 'error.network',
      internal: 'error.internal',
      sync_timeout: 'error.syncTimeout',
    }
    /** @returns the locale key describing one failure code. */
    function errorKey(error) {
      const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
      return ERROR_KEYS[code] || 'error.unknown'
    }
    function errorCode(error) {
      return error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
    }
    /** One same-origin JSON request; failures surface as UsageRequestError. */
    async function requestJson(url, init) {
      if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
        throw new UsageRequestError('network')
      }
      let response
      try {
        response = await window.fetch(url, Object.assign({ cache: 'no-store', headers: { accept: 'application/json' } }, init))
      } catch (error) {
        throw new UsageRequestError('network')
      }
      let payload = null
      try {
        payload = await response.json()
      } catch (error) {
        throw new UsageRequestError(response.status === 401 || response.status === 403 ? 'unauthorized' : 'unknown')
      }
      if (payload !== null && typeof payload === 'object' && payload.ok === true) return payload
      const code = payload !== null && typeof payload === 'object' && typeof payload.code === 'string'
        ? payload.code
        : response.status === 401 || response.status === 403 ? 'unauthorized' : 'unknown'
      throw new UsageRequestError(code, payload !== null && typeof payload === 'object' && typeof payload.message === 'string' ? payload.message : undefined)
    }
    function fetchStatus(options) {
      return requestJson(options !== undefined && options !== null && options.light === true
        ? ROUTES.status + '?light=1'
        : ROUTES.status)
    }
    function fetchOverview(filters) {
      const params = new URLSearchParams()
      if (filters.from && filters.to) {
        params.set('from', filters.from)
        params.set('to', filters.to)
      }
      if (filters.key) params.set('key', filters.key)
      if (filters.model) params.set('model', filters.model)
      const query = params.toString()
      return requestJson(ROUTES.overview + (query === '' ? '' : '?' + query))
    }
    /** UncensoredLLM token usage folded from local Session logs. */
    function fetchLocalUsage(filters) {
      const params = new URLSearchParams()
      if (filters.from && filters.to) {
        params.set('from', filters.from)
        params.set('to', filters.to)
      }
      const query = params.toString()
      return requestJson(ROUTES.localUsage + (query === '' ? '' : '?' + query))
    }
    /** GLM token/call history imported from BigModel expense-bill exports. */
    function fetchGlmUsage(filters) {
      const params = new URLSearchParams()
      if (filters.from && filters.to) {
        params.set('from', filters.from)
        params.set('to', filters.to)
      }
      if (filters.model) params.set('model', filters.model)
      const query = params.toString()
      return requestJson(ROUTES.glmUsage + (query === '' ? '' : '?' + query))
    }
    function postRefresh() {
      return requestJson(ROUTES.refresh, { method: 'POST' })
    }
    function delay(milliseconds) {
      return new Promise((resolve) => {
        window.setTimeout(resolve, milliseconds)
      })
    }
    const noop = () => {}

    /** Square inline SVG icons; stroke follows the surrounding text color. */
    function WalletIcon({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M3.75 8.5A2.75 2.75 0 0 1 6.5 5.75h10.5a2.25 2.25 0 0 1 2.25 2.25v1' }),
        h('path', { d: 'M3.75 8.5v8.25a2.5 2.5 0 0 0 2.5 2.5h11.5a2.5 2.5 0 0 0 2.5-2.5v-5' }),
        h('path', { d: 'M20.25 9.25h-3.4a1.75 1.75 0 0 0 0 3.5h3.4' }),
        h('circle', { cx: '16.85', cy: '11', r: '0.9', fill: 'currentColor', stroke: 'none' }),
      )
    }
    function RefreshIcon({ size, spinning }) {
      const paths = [
        h('path', { key: 'arc', d: 'M20 12a8 8 0 1 1-2.34-5.66' }),
        h('path', { key: 'head', d: 'M20 4v4.5h-4.5' }),
      ]
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      }, h('g', null, paths, spinning
        ? h('animateTransform', { attributeName: 'transform', type: 'rotate', from: '0 12 12', to: '360 12 12', dur: '0.9s', repeatCount: 'indefinite' })
        : null))
    }
    function ChevronLeftIcon({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      }, h('path', { d: 'M14.5 5.5 8 12l6.5 6.5' }))
    }
    function WarningIcon({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M12 4.75 21 19.5H3L12 4.75Z' }),
        h('path', { d: 'M12 10v4.25' }),
        h('circle', { cx: '12', cy: '17', r: '0.6', fill: 'currentColor', stroke: 'none' }),
      )
    }
    function SpinnerIcon({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': 'true', focusable: 'false',
      }, h('g', null,
        h('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }),
        h('animateTransform', { attributeName: 'transform', type: 'rotate', from: '0 12 12', to: '360 12 12', dur: '0.9s', repeatCount: 'indefinite' })))
    }

    /** Shared inline styles: only theme tokens, no literal colors. */
    const TH_BASE = {
      textAlign: 'left', padding: '8px 12px', fontSize: 12, fontWeight: 500, lineHeight: '18px',
      color: TOKENS.label2, borderBottom: '0.5px solid ' + TOKENS.stroke, whiteSpace: 'nowrap',
      background: TOKENS.cardFill, position: 'sticky', top: 0, zIndex: 1,
    }
    const S = {
      page: {
        boxSizing: 'border-box', height: '100%', minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
        background: 'var(--dsw-alias-bg-base)', color: TOKENS.label, fontSize: 14, lineHeight: '22px',
      },
      pageInner: { boxSizing: 'border-box', width: '100%', maxWidth: 1120, margin: '0 auto', padding: '0 clamp(16px, 3vw, 24px) 40px' },
      header: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px 16px' },
      headerMain: { minWidth: 0, flex: '1 1 320px' },
      titleRow: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' },
      title: { margin: 0, fontSize: 20, fontWeight: 500, lineHeight: '28px', color: TOKENS.label },
      headerSub: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', marginTop: 4, fontSize: 13, lineHeight: '20px', color: TOKENS.label2 },
      dot: { color: TOKENS.label3 },
      headerActions: { display: 'flex', alignItems: 'center', gap: 8, flex: 'none', paddingTop: 2 },
      banner: {
        boxSizing: 'border-box', display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 16,
        padding: '10px 14px', border: '0.5px solid ' + TOKENS.warn, borderRadius: 'var(--dsw-radius-md)',
        background: TOKENS.surface, color: TOKENS.label, fontSize: 13, lineHeight: '20px',
      },
      bannerDanger: { borderColor: TOKENS.danger },
      bannerIcon: { flex: 'none', color: TOKENS.warn, display: 'inline-flex', paddingTop: 1 },
      bannerText: { minWidth: 0, overflowWrap: 'anywhere' },
      cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginTop: 20 },
      card: {
        boxSizing: 'border-box', minWidth: 0, padding: '14px 16px', borderRadius: 'var(--dsw-radius-xl)',
        border: '0.5px solid ' + TOKENS.cardStroke, background: TOKENS.cardFill,
      },
      cardLabel: { fontSize: 13, lineHeight: '20px', color: TOKENS.label2 },
      cardValue: { marginTop: 6, fontSize: 22, lineHeight: '30px', fontWeight: 600, color: TOKENS.label, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' },
      cardSub: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: TOKENS.label3, overflowWrap: 'anywhere' },
      filterBar: {
        boxSizing: 'border-box', display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '12px 16px',
        marginTop: 20, padding: '14px 16px', borderRadius: 'var(--dsw-radius-xl)',
        border: '0.5px solid ' + TOKENS.cardStroke, background: TOKENS.cardFill,
      },
      field: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
      fieldLabel: { fontSize: 12, lineHeight: '18px', color: TOKENS.label2 },
      control: {
        boxSizing: 'border-box', height: 32, padding: '0 8px', border: '0.5px solid ' + TOKENS.stroke,
        borderRadius: 'var(--dsw-radius-sm)', background: TOKENS.surface, color: TOKENS.label,
        font: 'inherit', fontSize: 13, lineHeight: '20px',
      },
      filterHint: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', width: '100%', fontSize: 12, lineHeight: '18px', color: TOKENS.label3 },
      fieldError: { width: '100%', fontSize: 12, lineHeight: '18px', color: TOKENS.danger },
      summary: {
        boxSizing: 'border-box', display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '10px 28px',
        marginTop: 20, padding: '12px 16px', borderRadius: 'var(--dsw-radius-xl)',
        border: '0.5px solid ' + TOKENS.cardStroke, background: TOKENS.cardFill,
      },
      summaryStat: { display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 },
      summaryLabel: { fontSize: 12, lineHeight: '18px', color: TOKENS.label2, whiteSpace: 'nowrap' },
      summaryValue: { fontSize: 15, lineHeight: '22px', fontWeight: 600, color: TOKENS.label, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' },
      section: { marginTop: 24 },
      sectionHead: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '6px 10px', marginBottom: 10 },
      sectionTitle: { margin: 0, fontSize: 16, fontWeight: 600, lineHeight: '24px', color: TOKENS.label },
      sectionHint: { fontSize: 12, lineHeight: '18px', color: TOKENS.label3 },
      chart: { display: 'flex', alignItems: 'flex-end', gap: 2, height: 140, padding: '0 2px', borderBottom: '1px solid ' + TOKENS.stroke },
      chartBar: { flex: '1 1 0', minWidth: 2, minHeight: 1, background: TOKENS.brand, borderRadius: '2px 2px 0 0' },
      chartAxis: { display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 6, fontSize: 12, lineHeight: '18px', color: TOKENS.label3 },
      chartTip: {
        position: 'fixed', zIndex: 9999, pointerEvents: 'none', boxSizing: 'border-box',
        width: 340, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)', overflow: 'hidden',
        padding: '9px 11px', borderRadius: 'var(--dsw-radius-md)',
        border: '0.5px solid ' + TOKENS.stroke, background: TOKENS.surface,
        boxShadow: '0 8px 24px rgba(15, 23, 42, 0.16)',
        fontSize: 12, lineHeight: '19px', color: TOKENS.label,
      },
      chartTipTitle: { marginBottom: 4, fontWeight: 600, color: TOKENS.label },
      chartTipRow: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
      chartTipLabel: { display: 'inline-flex', alignItems: 'flex-start', gap: 6, color: TOKENS.label2, minWidth: 0, overflowWrap: 'anywhere' },
      chartTipValue: { fontVariantNumeric: 'tabular-nums', color: TOKENS.label, fontWeight: 500, whiteSpace: 'nowrap', flex: 'none' },
      chartTipDot: { width: 8, height: 8, borderRadius: '50%', flex: 'none', marginTop: 5 },
      chartTipSection: { marginTop: 6, paddingTop: 6, borderTop: '0.5px solid ' + TOKENS.stroke, fontWeight: 600 },
      chartTipNote: { marginTop: 6, paddingTop: 6, borderTop: '0.5px solid ' + TOKENS.stroke, color: TOKENS.label3 },
      chartEmpty: {
        boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', height: 140,
        border: '0.5px dashed ' + TOKENS.stroke, borderRadius: 'var(--dsw-radius-md)', fontSize: 13, lineHeight: '20px', color: TOKENS.label3,
      },
      tableWrap: { boxSizing: 'border-box', border: '0.5px solid ' + TOKENS.cardStroke, borderRadius: 'var(--dsw-radius-lg)', overflow: 'auto' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 13, lineHeight: '20px', color: TOKENS.label },
      th: TH_BASE,
      thNum: Object.assign({}, TH_BASE, { textAlign: 'right' }),
      td: { padding: '10px 12px', borderBottom: '0.5px solid ' + TOKENS.stroke, verticalAlign: 'top', color: TOKENS.label },
      tdNum: { padding: '10px 12px', borderBottom: '0.5px solid ' + TOKENS.stroke, verticalAlign: 'top', color: TOKENS.label, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
      tdEmpty: { padding: '16px 12px', color: TOKENS.label3, textAlign: 'center' },
      cellMain: { overflowWrap: 'anywhere' },
      cellSub: { marginTop: 2, fontSize: 12, lineHeight: '18px', color: TOKENS.label3, fontFamily: 'var(--dsh-font-family-code, monospace)', overflowWrap: 'anywhere' },
      statusPanel: {
        boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
        maxWidth: 520, margin: '48px auto 0', padding: '28px 24px', borderRadius: 'var(--dsw-radius-xl)',
        border: '0.5px solid ' + TOKENS.cardStroke, background: TOKENS.cardFill, textAlign: 'center',
      },
      statusIcon: { color: TOKENS.label3, display: 'inline-flex' },
      statusIconDanger: { color: TOKENS.danger },
      statusTitle: { margin: 0, fontSize: 16, fontWeight: 600, lineHeight: '24px', color: TOKENS.label },
      statusHint: { margin: 0, fontSize: 13, lineHeight: '22px', color: TOKENS.label2, overflowWrap: 'anywhere' },
      footerLabel: { minWidth: 0, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      footerBalances: {
        display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'stretch',
        gap: 0, minWidth: 0, flex: '1 1 auto', overflow: 'hidden',
      },
      footerBalanceLine: {
        fontSize: 11, lineHeight: '15px', whiteSpace: 'nowrap', overflow: 'hidden',
        textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums', color: TOKENS.label2,
      },
      footerBalanceProvider: { color: TOKENS.label3, fontWeight: 600 },
      footerStrip: {
        position: 'fixed', zIndex: 40, boxSizing: 'border-box',
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4,
        padding: '6px 6px', borderRadius: 'var(--dsw-radius-lg)',
        border: '0.5px solid ' + TOKENS.cardStroke, background: TOKENS.cardFill,
        boxShadow: '0 4px 14px rgba(15, 23, 42, 0.08)', cursor: 'pointer',
      },
      footerChip: {
        display: 'inline-flex', alignItems: 'center', gap: 4,
        minWidth: 0, padding: '2px 6px', borderRadius: 999,
        border: '0.5px solid transparent',
        fontSize: 11, lineHeight: '16px', fontVariantNumeric: 'tabular-nums',
      },
      footerChipDot: { width: 7, height: 7, borderRadius: '50%', flex: 'none' },
      footerChipLabel: { color: TOKENS.label3, fontWeight: 600, whiteSpace: 'nowrap' },
      footerChipValue: { color: TOKENS.label, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      footerGrid: {
        display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 4, rowGap: 1,
        width: '100%', minWidth: 0, overflow: 'hidden',
      },
      footerGridChip: {
        display: 'flex', alignItems: 'center', gap: 2, minWidth: 0,
        fontSize: 9, lineHeight: '12px', whiteSpace: 'nowrap', overflow: 'hidden',
        fontVariantNumeric: 'tabular-nums',
      },
      footerGridDot: { width: 6, height: 6, borderRadius: '50%', flex: 'none' },
      footerGridLabel: { color: TOKENS.label3, fontWeight: 600, flex: 'none' },
      footerGridValue: { color: TOKENS.label, overflow: 'hidden', textOverflow: 'ellipsis' },
    }

    /** Native-looking button: hover/focus handled with React state (inline styles only). */
    function UiButton(props) {
      const [hovered, setHovered] = useState(false)
      const [focused, setFocused] = useState(false)
      const variant = props.variant || 'outline'
      const disabled = props.disabled === true
      let background = 'transparent'
      let color = TOKENS.label
      let border = '0.5px solid ' + TOKENS.stroke
      if (variant === 'primary') {
        background = hovered && !disabled ? 'var(--dsw-alias-button-primary-hover)' : 'var(--dsw-alias-button-primary-fill)'
        color = 'var(--dsw-alias-label-primary-foreground)'
        border = 'none'
      } else if (variant === 'ghost') {
        background = hovered && !disabled ? TOKENS.hover : 'transparent'
        border = 'none'
      } else if (hovered && !disabled) {
        background = TOKENS.hover
      }
      const style = Object.assign({
        boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
        height: 36, padding: variant === 'ghost' ? '0 10px' : variant === 'primary' ? '0 16px' : '0 14px',
        font: 'inherit', fontSize: 14, lineHeight: '22px', fontWeight: variant === 'primary' ? 500 : 400,
        color, background, border, borderRadius: 'var(--dsw-radius-md)',
        cursor: disabled ? 'default' : 'pointer', whiteSpace: 'nowrap', flex: 'none',
        opacity: disabled ? 0.5 : 1, outline: 'none',
        boxShadow: focused ? '0 0 0 var(--dsw-focus-ring-width, 2px) var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))' : 'none',
      }, props.style)
      return h('button', {
        type: 'button',
        disabled,
        'data-testid': props.testId,
        'aria-label': props.ariaLabel,
        title: props.title,
        onClick: disabled ? undefined : props.onClick,
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        style,
      }, props.children)
    }

    function StatCard({ label, value, sub, danger, accent }) {
      const provider = accent === undefined || accent === null
        ? null
        : PROVIDERS.find((item) => item.id === accent) ?? null
      const tone = provider === null
        ? null
        : { accent: provider.accent, fill: provider.faint, stroke: provider.stroke }
      const cardStyle = tone === null ? S.card : Object.assign({}, S.card, { background: tone.fill, borderColor: tone.stroke })
      const labelStyle = tone === null ? S.cardLabel : Object.assign({}, S.cardLabel, { color: tone.accent, fontWeight: 600 })
      const valueStyle = danger === true
        ? Object.assign({}, S.cardValue, { color: TOKENS.danger })
        : S.cardValue
      const subStyle = danger === true
        ? Object.assign({}, S.cardSub, { color: TOKENS.danger })
        : S.cardSub
      return h('div', { style: cardStyle },
        h('div', { style: labelStyle }, label),
        h('div', { style: valueStyle }, value),
        sub === undefined || sub === null || sub === '' ? null : h('div', { style: subStyle }, sub))
    }
    function Field({ label, children }) {
      return h('label', { style: S.field },
        h('span', { style: S.fieldLabel }, label),
        children)
    }
    function Section({ title, hint, children, accent }) {
      const dot = accent === undefined || accent === null
        ? null
        : (PROVIDERS.find((item) => item.id === accent) ?? null)
      const dotColor = dot === null ? null : dot.accent
      return h('section', { style: S.section },
        h('div', { style: S.sectionHead },
          h('h2', { style: dotColor === null ? S.sectionTitle : Object.assign({}, S.sectionTitle, { display: 'inline-flex', alignItems: 'center', gap: 8 }) },
            dotColor === null ? title : [h('span', { key: 'dot', style: { width: 9, height: 9, borderRadius: '50%', background: dotColor, flex: 'none' } }), title]),
          hint === undefined ? null : h('span', { style: S.sectionHint }, hint)),
        children)
    }
    function StatusPanel({ icon, danger, title, hint, children }) {
      return h('div', { style: S.statusPanel },
        h('span', { style: danger ? S.statusIconDanger : S.statusIcon }, icon),
        h('h2', { style: S.statusTitle }, title),
        hint === undefined ? null : h('p', { style: S.statusHint }, hint),
        children)
    }
    function Spinner() {
      return h('span', { style: S.statusIcon }, h(SpinnerIcon, { size: 22 }))
    }

    /** Find the shell's account launcher button without depending on another
     *  package's class names: the launcher is the one menu button that carries
     *  the accounting row's `data-collapsed` geometry state. */
    function findAccountLauncher() {
      if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null
      const button = document.querySelector('button[aria-haspopup="menu"][data-collapsed]')
      if (!(button instanceof HTMLElement)) return null
      const rect = button.getBoundingClientRect()
      if (rect.width < 120 || rect.height < 32) return null
      return button
    }

    /**
     * The shell row that hosts the account launcher plus any status/update
     * indicators rendered beside it (the row carries a `*_triggerRow` class).
     */
    function findLauncherRow(launcher) {
      let current = launcher
      let guard = 0
      while (current !== null && guard < 10) {
        const className = typeof current.className === 'string' ? current.className : ''
        if (className.indexOf('triggerRow') !== -1) return current
        current = current.parentElement
        guard += 1
      }
      return null
    }

    /**
     * Sidebar-foot entry. In the wide sidebar it is overlaid on the right half of
     * the account launcher row, so the avatar button keeps the left half and the
     * two controls share one row exactly as requested. The geometry is computed
     * synchronously from the live launcher rect (no requestAnimationFrame, which
     * is paused while the app window is occluded) and applied as plain inline
     * styles: the slot row collapses through a negative bottom margin and the
     * button is translated onto the launcher row. In the rail it falls back to
     * the plain 36x36 icon button in the footer-action row.
     */
    function UsageFooterAction(props) {
      const { t, wide } = props
      const [hovered, setHovered] = useState(false)
      const [focused, setFocused] = useState(false)
      const [split, setSplit] = useState(null)
      const buttonRef = useRef(null)
      const splitRef = useRef(null)
      const label = t('footer.label')
      const [balances, setBalances] = useState(null)

      // The entry shows both provider balances even while the panel is closed:
      // fetch once on mount, then about every four hours (and when the page
      // becomes visible again after being in the background for a while).
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        let alive = true
        let timer = 0
        let retryTimer = 0
        let attempts = 0
        const load = async () => {
          try {
            const next = await fetchStatus({ light: true })
            if (!alive) return
            const value = next !== null && typeof next === 'object' && next.balances !== null && typeof next.balances === 'object'
              ? next.balances
              : null
            setBalances(value)
            const complete = value !== null && PROVIDERS.every((provider) => value[provider.id] !== null && typeof value[provider.id] === 'object')
            if (!complete && attempts < 10) {
              attempts += 1
              retryTimer = window.setTimeout(() => {
                retryTimer = 0
                void load()
              }, 3000)
              return
            }
            attempts = 0
            if (retryTimer !== 0) {
              window.clearTimeout(retryTimer)
              retryTimer = 0
            }
          } catch (error) {
            // The Host may still be registering its routes right after a
            // reload/restart; back off and retry instead of staying blank
            // until the next two-hour tick.
            if (!alive) return
            if (attempts >= 6) {
              // Keep the entry readable even when the local Host is unavailable.
              setBalances({ deepseek: null, ulm: null })
              return
            }
            attempts += 1
            retryTimer = window.setTimeout(() => {
              retryTimer = 0
              void load()
            }, Math.min(15000, Math.round(1500 * Math.pow(1.7, attempts))))
          }
        }
        void load()
        timer = window.setInterval(() => { void load() }, BALANCES_AUTO_REFRESH_MS)
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') void load()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return () => {
          alive = false
          window.clearInterval(timer)
          if (retryTimer !== 0) window.clearTimeout(retryTimer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
        // Mount-only: the cadence is owned by BALANCES_AUTO_REFRESH_MS.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      useLayoutEffect(() => {
        if (!wide || typeof window === 'undefined') {
          splitRef.current = null
          setSplit(null)
          return undefined
        }
        let alive = true
        let timer = 0
        let attempts = 0
        let observer = null
        let mutation = null
        /** Retry the measurement a few times while the shell finishes mounting. */
        const schedule = () => {
          if (!alive || attempts >= 20 || timer !== 0) return
          attempts += 1
          timer = window.setTimeout(() => {
            timer = 0
            compute()
          }, 300)
        }
        /** Measure the launcher row and compute this button's right-side placement. */
        const compute = () => {
          if (!alive) return
          const button = buttonRef.current
          const launcher = findAccountLauncher()
          if (button === null || launcher === null) {
            schedule()
            return
          }
          const launcherRect = launcher.getBoundingClientRect()
          const rect = button.getBoundingClientRect()
          const height = Math.round(launcherRect.height)
          // The account launcher shares its row with the shell's connection and
          // update indicators. Never extend past the launcher's own right edge:
          // when such an indicator mounts, the flex launcher shrinks and this
          // measurement keeps the balance button clear of it.
          const row = findLauncherRow(launcher)
          let rightLimit = launcherRect.right
          if (row !== null) {
            for (const sibling of row.children) {
              if (sibling === launcher || sibling.contains(launcher)) continue
              const siblingRect = sibling.getBoundingClientRect()
              if (siblingRect.width <= 0 || siblingRect.height <= 0) continue
              if (siblingRect.bottom <= launcherRect.top + 1 || siblingRect.top >= launcherRect.bottom - 1) continue
              rightLimit = Math.min(rightLimit, siblingRect.left)
            }
          }
          const available = Math.max(90, rightLimit - launcherRect.left)
          const half = available / 2
          // Prefer the exact half split; keep a readable label by allowing a
          // slightly wider right half when indicators narrow the launcher.
          const width = Math.round(Math.min(Math.max(half, 140), available - 62))
          const compact = width < 134
          if (width < 90 || height < 36) {
            schedule()
            return
          }
          const previous = splitRef.current
          // Undo the already-applied translate so both passes share one origin.
          const baseLeft = previous === null ? rect.left : rect.left - previous.dx
          const baseTop = previous === null ? rect.top : rect.top - previous.dy
          const targetLeft = rightLimit - width
          const targetTop = launcherRect.top
          const dx = Math.round(targetLeft - baseLeft)
          const dy = previous === null
            // First pass: collapsing the slot row moves this row down by its height.
            ? Math.round(targetTop - baseTop - height)
            : Math.round(targetTop - baseTop)
          const next = { width, height, dx, dy, compact }
          if (previous === null || previous.width !== next.width || previous.height !== next.height
            || previous.dx !== next.dx || previous.dy !== next.dy || previous.compact !== next.compact
            ) {
            splitRef.current = next
            setSplit(next)
          }
          schedule()
        }
        compute()
        window.addEventListener('resize', compute)
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(compute)
          const launcher = findAccountLauncher()
          if (launcher !== null) observer.observe(launcher)
          const row = launcher === null ? null : findLauncherRow(launcher)
          if (row !== null) observer.observe(row)
        }
        if (typeof MutationObserver === 'function') {
          const launcher = findAccountLauncher()
          const row = launcher === null ? null : findLauncherRow(launcher)
          const target = row === null ? launcher : row
          if (target !== null) {
            mutation = new MutationObserver(compute)
            mutation.observe(target, { childList: true, subtree: target === row })
          }
        }
        return () => {
          alive = false
          attempts = 99
          clearTimeout(timer)
          window.removeEventListener('resize', compute)
          if (observer !== null) observer.disconnect()
          if (mutation !== null) mutation.disconnect()
        }
      }, [wide])

      const compact = split !== null && split.compact === true
      const providerChips = PROVIDERS.map((provider) => {
        const entry = balances !== null && balances[provider.id] !== null && typeof balances[provider.id] === 'object'
          ? balances[provider.id]
          : null
        let value = '—'
        let full = '—'
        if (balances === null) {
          value = t('footer.loading')
          full = t('footer.loading')
        } else if (entry !== null) {
          if (provider.id === 'deepseek') {
            full = formatBalance(entry.total, entry.currency || 'CNY')
            value = Number.isFinite(Number(entry.total)) ? Number(entry.total).toFixed(1) : '—'
          } else if (provider.id === 'ulm') {
            full = entry.available === null || entry.available === undefined ? '—' : formatUsd(entry.available)
            value = entry.available === null || entry.available === undefined ? '—' : '$' + Number(entry.available).toFixed(0)
          } else {
            full = entry.available === null || entry.available === undefined ? '—' : formatMoney2(entry.available, entry.currency || 'CNY')
            value = entry.available === null || entry.available === undefined ? '—' : Number(entry.available).toFixed(1)
          }
        }
        return { provider, value, full, low: entry !== null && entry.low === true }
      })
      const detailHint = providerChips.map((chip) => chip.provider.short + ' ' + chip.full).join(' · ')
      const rowStyle = split === null ? {} : {
        width: split.width, height: split.height, marginBottom: -split.height,
        flex: '0 0 auto', position: 'relative', zIndex: 2,
        transform: 'translate(' + split.dx + 'px, ' + split.dy + 'px)',
        // Cover the launcher's full-row hover pill: the right half keeps the
        // sidebar surface unless this button itself is hovered, so hovering the
        // avatar only highlights the avatar half and vice versa.
        background: hovered ? TOKENS.hover : TOKENS.sidebarFill,
        borderRadius: '0 var(--dsw-radius-md) var(--dsw-radius-md) 0',
      }
      const entryButton = h('button', {
        ref: buttonRef,
        type: 'button',
        'data-testid': 'usage-footer-entry',
        'aria-label': detailHint,
        title: detailHint,
        onClick: props.onSelect,
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: (event) => {
          // Ring only for keyboard focus; a mouse click should not leave one behind.
          let keyboard = true
          try { keyboard = event.target.matches(':focus-visible') } catch { keyboard = true }
          setFocused(keyboard)
        },
        onBlur: () => setFocused(false),
        style: Object.assign({
          boxSizing: 'border-box', display: 'flex', alignItems: 'center',
          justifyContent: wide ? 'flex-start' : 'center',
          gap: compact ? 6 : 8, width: wide ? '100%' : 36, height: wide ? 44 : 36,
          padding: wide ? (compact ? '6px 6px' : '6px 8px') : 0, margin: 0, minWidth: 0, flex: 'none',
          border: 'none', borderRadius: 'var(--dsw-radius-md)',
          background: hovered ? TOKENS.hover : 'transparent',
          color: TOKENS.label, font: 'inherit', fontSize: compact ? 13 : 14, lineHeight: '22px',
          textAlign: 'left', cursor: 'pointer', outline: 'none',
          boxShadow: focused ? '0 0 0 var(--dsw-focus-ring-width, 2px) var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))' : 'none',
        }, rowStyle),
      }, wide ? h('span', { style: S.footerGrid, 'aria-hidden': 'true' }, providerChips.map((chip) => h('span', {
        key: chip.provider.id,
        style: S.footerGridChip,
      },
      h('span', { style: Object.assign({}, S.footerGridDot, { background: chip.provider.accent }) }),
      h('span', { style: S.footerGridLabel }, chip.provider.short),
      h('span', { style: chip.low ? Object.assign({}, S.footerGridValue, { color: TOKENS.danger }) : S.footerGridValue }, chip.value)))) : h('span', {
        // Rail mode has no room for text; keep the currency glyph.
        'aria-hidden': 'true',
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 18, height: 18, flex: 'none',
          fontSize: 16, fontWeight: 600, lineHeight: 1,
        },
      }, '¥'))
      return entryButton
    }

    /** The global main-panel page: balance cards, filters, summary, chart, tables. */
    function UsagePage(props) {
      const { t } = props
      const back = typeof props.onBack === 'function' ? props.onBack : noop

      const [phase, setPhase] = useState('loading')
      const [status, setStatus] = useState(null)
      const [bootError, setBootError] = useState(null)
      const [staleError, setStaleError] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const [refreshError, setRefreshError] = useState(null)
      const [allTime, setAllTime] = useState(null)
      const [localUsage, setLocalUsage] = useState(null)
      const [glmUsage, setGlmUsage] = useState(null)
      const [view, setView] = useState({ data: null, loading: false, error: null })
      const [chartTip, setChartTip] = useState(null)
      const [preset, setPreset] = useState('all')
      const [keyFilter, setKeyFilter] = useState('')
      const [modelFilter, setModelFilter] = useState('')
      const [customFrom, setCustomFrom] = useState('')
      const [customTo, setCustomTo] = useState('')
      const [customError, setCustomError] = useState('')

      const aliveRef = useRef(true)
      const viewSeqRef = useRef(0)
      const refreshBusyRef = useRef(false)
      /** Latest committed filter state, read by async paths that outlive a render. */
      const filtersRef = useRef({ preset: 'all', customFrom: '', customTo: '', keyFilter: '', modelFilter: '' })
      filtersRef.current = { preset, customFrom, customTo, keyFilter, modelFilter }
      /** Latest all-history payload, read by async paths that outlive a render. */
      const allTimeRef = useRef(null)

      // A Darwin transparent titlebar overlays the frame; Windows/Linux pad it.
      // The center column already starts below the titlebar, so keep this modest.
      const headerPaddingTop = useMemo(() => {
        if (typeof document === 'undefined' || typeof document.documentElement.getAttribute !== 'function') return 20
        return document.documentElement.getAttribute('data-platform') === 'darwin'
          ? 'calc(20px + var(--dsh-frame-top-clearance, 0px))'
          : 20
      }, [])

      useEffect(() => {
        aliveRef.current = true
        boot()
        return () => {
          aliveRef.current = false
        }
        // Boot once per mount; the panel unmounts when another main panel is selected.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      // Keep the balance cards fresh while the panel is open: re-read the status
      // payload about every four hours (the scheduler's cadence) without touching
      // the usage history that stays valid for the cached dataset.
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        let alive = true
        const refreshBalancesOnly = async () => {
          try {
            const next = await fetchStatus({ light: true })
            if (!alive) return
            setStatus(next)
            setStaleError(next.error || null)
            // Session logs can grow between panel loads; refresh the local fold too.
            void loadLocalUsage()
            void loadGlmUsage()
          } catch (error) {
            void error
          }
        }
        const timer = window.setInterval(() => { void refreshBalancesOnly() }, BALANCES_AUTO_REFRESH_MS)
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') void refreshBalancesOnly()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return () => {
          alive = false
          window.clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
        // Mount-only cadence; balances-only refresh keeps the history untouched.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      function currentFilters() {
        return Object.assign({}, filtersRef.current)
      }
      async function loadAllTime() {
        const data = await fetchOverview({})
        if (aliveRef.current) {
          allTimeRef.current = data
          setAllTime(data)
        }
        return data
      }
      /** UncensoredLLM token usage from local Session logs for the active range. */
      async function loadLocalUsage(nextFilters) {
        const filters = nextFilters || currentFilters()
        const range = rangeForPreset(filters.preset, filters.customFrom, filters.customTo)
        try {
          const data = await fetchLocalUsage({ from: range.from, to: range.to })
          if (aliveRef.current) setLocalUsage(data)
        } catch (error) {
          if (aliveRef.current) setLocalUsage(null)
        }
      }
      /** GLM token/call history from the imported expense-bill snapshot. */
      async function loadGlmUsage(nextFilters) {
        const filters = nextFilters || currentFilters()
        const range = rangeForPreset(filters.preset, filters.customFrom, filters.customTo)
        try {
          // Like the local fold, GLM history follows only the date range; the
          // model dropdown lists DeepSeek bill models, not GLM model names.
          const data = await fetchGlmUsage({ from: range.from, to: range.to })
          if (aliveRef.current) setGlmUsage(data.available === false ? null : data)
        } catch (error) {
          if (aliveRef.current) setGlmUsage(null)
        }
      }
      /**
       * Fetch the overview for one filter set. All-time-equivalent requests reuse
       * the already loaded all-history payload instead of hitting the route again.
       */
      async function reloadView(nextFilters) {
        const filters = nextFilters || currentFilters()
        const range = rangeForPreset(filters.preset, filters.customFrom, filters.customTo)
        const isAllTime = !range.from && !filters.keyFilter && !filters.modelFilter
        const sequence = ++viewSeqRef.current
        setChartTip(null)
        setView((previous) => ({ data: previous.data, loading: true, error: null }))
        // The local relay-usage fold is independent of the DeepSeek overview.
        void loadLocalUsage(filters)
        void loadGlmUsage(filters)
        const cachedAllTime = allTimeRef.current
        if (isAllTime && cachedAllTime !== null) {
          if (aliveRef.current && sequence === viewSeqRef.current) {
            setView({ data: cachedAllTime, loading: false, error: null })
          }
          return
        }
        try {
          const data = await fetchOverview({ from: range.from, to: range.to, key: filters.keyFilter, model: filters.modelFilter })
          if (!aliveRef.current || sequence !== viewSeqRef.current) return
          setView({ data, loading: false, error: null })
        } catch (error) {
          if (!aliveRef.current || sequence !== viewSeqRef.current) return
          if (errorCode(error) === 'signed_out') {
            setPhase('signed_out')
            setBootError(error)
            return
          }
          setView({ data: null, loading: false, error })
        }
      }
      /** Poll the status route while the first full sync is running, then load data. */
      async function waitForFirstSync() {
        for (let attempt = 0; attempt < SYNC_POLL_MAX; attempt += 1) {
          await delay(SYNC_POLL_MS)
          if (!aliveRef.current) return
          let next
          try {
            next = await fetchStatus()
          } catch (error) {
            continue
          }
          if (!aliveRef.current) return
          setStatus(next)
          setStaleError(next.error || null)
          if (next.signedIn === false) {
            setPhase('signed_out')
            return
          }
          if (next.syncing === true) continue
          try {
            await loadAllTime()
            await reloadView()
          } catch (error) {
            if (!aliveRef.current) return
            setBootError(error)
            setPhase(errorCode(error) === 'signed_out' ? 'signed_out' : 'error')
            return
          }
          if (aliveRef.current) setPhase('ready')
          return
        }
        if (!aliveRef.current) return
        setBootError(new UsageRequestError('sync_timeout'))
        setPhase('error')
      }
      async function boot() {
        setPhase('loading')
        setBootError(null)
        setRefreshError(null)
        setStaleError(null)
        let next
        try {
          next = await fetchStatus()
        } catch (error) {
          if (!aliveRef.current) return
          setStatus(null)
          setBootError(error)
          setPhase(errorCode(error) === 'signed_out' ? 'signed_out' : 'error')
          return
        }
        if (!aliveRef.current) return
        setStatus(next)
        setStaleError(next.error || null)
        if (next.signedIn === false) {
          setPhase('signed_out')
          return
        }
        if (next.syncing === true && next.lastSync === null) {
          setPhase('syncing')
          await waitForFirstSync()
          return
        }
        try {
          await loadAllTime()
        } catch (error) {
          if (!aliveRef.current) return
          setBootError(error)
          setPhase(errorCode(error) === 'signed_out' ? 'signed_out' : 'error')
          return
        }
        await reloadView()
        if (!aliveRef.current) return
        setPhase('ready')
      }
      async function onRefresh() {
        if (refreshBusyRef.current) return
        refreshBusyRef.current = true
        setRefreshing(true)
        setRefreshError(null)
        try {
          await postRefresh()
          if (!aliveRef.current) return
          const next = await fetchStatus()
          if (!aliveRef.current) return
          setStatus(next)
          setStaleError(next.error || null)
          if (next.signedIn === false) {
            setPhase('signed_out')
            return
          }
          if (next.syncing === true && next.lastSync === null) {
            setPhase('syncing')
            await waitForFirstSync()
            return
          }
          await loadAllTime()
          await reloadView()
          if (aliveRef.current) setPhase('ready')
        } catch (error) {
          if (!aliveRef.current) return
          if (errorCode(error) === 'signed_out') {
            setPhase('signed_out')
            setBootError(error)
          } else {
            setRefreshError(error)
          }
        } finally {
          refreshBusyRef.current = false
          if (aliveRef.current) setRefreshing(false)
        }
      }

      function onPresetChange(event) {
        const value = event.target.value
        setPreset(value)
        setCustomError('')
        if (value === 'custom') {
          // Seed the draft inputs from the current range; only 应用 commits them.
          if (!customFrom || !customTo) {
            const range = rangeForPreset(preset, customFrom, customTo)
            const fallback = range.from
              ? { from: range.from, to: range.to }
              : { from: addUtcDays(utcToday(), -6), to: utcToday() }
            setCustomFrom(fallback.from)
            setCustomTo(fallback.to)
          }
          return
        }
        const next = Object.assign(currentFilters(), { preset: value })
        filtersRef.current = next
        if (phase === 'ready') reloadView(next)
      }
      function onKeyChange(event) {
        const value = event.target.value
        setKeyFilter(value)
        const next = Object.assign(currentFilters(), { keyFilter: value })
        filtersRef.current = next
        if (phase === 'ready') reloadView(next)
      }
      function onModelChange(event) {
        const value = event.target.value
        setModelFilter(value)
        const next = Object.assign(currentFilters(), { modelFilter: value })
        filtersRef.current = next
        if (phase === 'ready') reloadView(next)
      }
      function onApplyRange() {
        if (!customFrom || !customTo) {
          setCustomError('error.rangeRequired')
          return
        }
        if (customFrom > customTo) {
          setCustomError('error.range')
          return
        }
        setCustomError('')
        const next = Object.assign(currentFilters(), { preset: 'custom', customFrom, customTo })
        filtersRef.current = next
        if (phase === 'ready') reloadView(next)
      }

      const describeError = (error) => t(errorKey(error))
      // Instant chart tooltip (native `title` waits about a second, and the
      // user wants the day's tokens and spend without that delay).
      const hideChartTip = () => setChartTip(null)
      function showChartTip(event, title, rows) {
        if (typeof window === 'undefined') return
        const width = 340
        const height = Math.min(40 + rows.length * 20, window.innerHeight - 16)
        const left = Math.max(8, Math.min(event.clientX + 14, window.innerWidth - width - 8))
        const top = Math.max(8, Math.min(event.clientY + 14, window.innerHeight - height - 8))
        setChartTip({ left, top, title, rows })
      }
      function renderChartTip() {
        if (chartTip === null) return null
        return h('div', { style: Object.assign({}, S.chartTip, { left: chartTip.left, top: chartTip.top }), role: 'tooltip' },
          h('div', { style: S.chartTipTitle }, chartTip.title),
          chartTip.rows.map((row, index) => {
            if (row.note !== undefined) return h('div', { key: index, style: S.chartTipNote }, row.note)
            return h('div', { key: index, style: Object.assign({}, S.chartTipRow, row.section === true ? S.chartTipSection : null) },
              h('span', { style: Object.assign({}, S.chartTipLabel, row.indent === true ? { paddingLeft: 14 } : null) },
                row.color === undefined ? null : h('span', { style: Object.assign({}, S.chartTipDot, { background: row.color }) }),
                row.label),
              row.value === undefined ? null : h('span', { style: S.chartTipValue }, row.value))
          }))
      }
      /** One model-detail row for a per-day tooltip. */
      function modelTipRow(model) {
        return {
          label: model.model,
          value: t('combined.cell', { tokens: formatInteger(model.tokens), calls: formatInteger(model.requests) }),
          indent: true,
        }
      }
      /** Rows for one DS day: tokens, spend, requests, then per-model detail. */
      function dsDayTipRows(day) {
        const cost = Number(day.cost)
        const rows = [
          { label: t('summary.tokens'), value: formatInteger(day.tokens), color: TOKENS.dsAccent },
          { label: t('summary.cost'), value: Number.isFinite(cost) ? formatMoney(cost, viewCurrency) : '—' },
          { label: t('summary.requests'), value: t('unit.times', { value: formatInteger(day.requests) }) },
        ]
        for (const model of Array.isArray(day.models) ? day.models : []) rows.push(modelTipRow(model))
        return rows
      }
      const balance = status !== null && status.balance !== null && typeof status.balance === 'object' ? status.balance : null
      const balances = status !== null && status.balances !== null && typeof status.balances === 'object' ? status.balances : null
      const dsBalance = balances !== null && balances.deepseek !== null && typeof balances.deepseek === 'object' ? balances.deepseek : balance
      const ulm = balances !== null && balances.ulm !== null && typeof balances.ulm === 'object' ? balances.ulm : null
      const ulmSub = ulm === null
        ? t('card.ulmPending')
        : ulm.available === null
          ? t('card.ulmUnavailable')
          : ulm.low === true
            ? t('card.ulmLow')
            : t('card.ulmSub', { time: formatDateTime(ulm.updatedAt) || t('time.never') })
      const totals = allTime !== null && allTime.totals !== null && typeof allTime.totals === 'object' ? allTime.totals : null
      const currency = (allTime !== null && typeof allTime.currency === 'string' ? allTime.currency : null)
        || (balance !== null && typeof balance.currency === 'string' ? balance.currency : null)
        || 'CNY'
      const accountLine = status !== null && status.signedIn === true
        ? (status.account !== null && typeof status.account === 'object' && typeof status.account.name === 'string' && status.account.name !== ''
          ? t('account.signedInAs', { name: status.account.name })
          : t('account.generic'))
        : null
      const syncLine = status === null
        ? null
        : typeof status.lastSync === 'number'
          ? t('updatedAt', { time: formatDateTime(status.lastSync) || t('time.never') })
          : t('time.never')
      const syncingNow = status !== null && status.syncing === true
      const refreshDisabled = refreshing || phase === 'loading' || phase === 'syncing' || phase === 'signed_out' || phase === 'error'
      const keys = status !== null && Array.isArray(status.keys) ? status.keys : []
      const models = status !== null && Array.isArray(status.models) ? status.models : []
      const keyOptions = keyFilter !== '' && keys.indexOf(keyFilter) === -1 ? [keyFilter].concat(keys) : keys
      const modelOptions = modelFilter !== '' && models.indexOf(modelFilter) === -1 ? [modelFilter].concat(models) : models
      const viewData = view.data
      const viewCurrency = viewData !== null && typeof viewData.currency === 'string' ? viewData.currency : currency

      function renderHeader() {
        return h('header', { style: Object.assign({}, S.header, { paddingTop: headerPaddingTop }) },
          h('div', { style: S.headerMain },
            h('div', { style: S.titleRow },
              h(UiButton, {
                variant: 'ghost',
                onClick: back,
                testId: TID.back,
                ariaLabel: t('back'),
                title: t('back'),
                style: { paddingLeft: 0, paddingRight: 8 },
              }, h(ChevronLeftIcon, { size: 18 }), h('span', null, t('back'))),
              h('h1', { style: S.title }, t('panel.title')),
            ),
            h('div', { style: S.headerSub },
              accountLine === null ? null : h('span', null, accountLine),
              accountLine !== null && (syncLine !== null || syncingNow) ? h('span', { style: S.dot }, '·') : null,
              syncLine === null ? null : h('span', null, syncLine),
              syncingNow ? h('span', { style: S.dot }, '·') : null,
              syncingNow ? h('span', null, t('refreshing')) : null),
          ),
          h('div', { style: S.headerActions },
            h(UiButton, {
              variant: 'outline',
              onClick: onRefresh,
              disabled: refreshDisabled,
              testId: TID.refresh,
              ariaLabel: t('refresh'),
              title: t('refresh'),
            }, h(RefreshIcon, { size: 16, spinning: refreshing }), h('span', null, refreshing ? t('refreshing') : t('refresh')))),
        )
      }

      function renderBanner(message, danger) {
        return h('div', { style: danger ? Object.assign({}, S.banner, S.bannerDanger) : S.banner, role: 'status' },
          h('span', { style: danger ? Object.assign({}, S.bannerIcon, { color: TOKENS.danger }) : S.bannerIcon }, h(WarningIcon, { size: 16 })),
          h('span', { style: S.bannerText }, message))
      }

      function summaryStat(label, value, key, color) {
        return h('div', { key, style: S.summaryStat },
          h('span', { style: S.summaryLabel }, label),
          h('span', { style: color === undefined ? S.summaryValue : Object.assign({}, S.summaryValue, { color }) }, value))
      }
      function legendItem(color, label) {
        return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          h('span', { style: { width: 10, height: 10, borderRadius: 3, background: color, flex: 'none' } }),
          label)
      }
      function renderSummary() {
        if (viewData === null) return null
        const dataTotals = viewData.totals !== null && typeof viewData.totals === 'object' ? viewData.totals : { tokens: 0, cost: 0, requests: 0 }
        const period = viewData.from && viewData.to ? viewData.from + ' ~ ' + viewData.to : t('summary.allTime')
        const all = viewData.allTime === true
        return h('div', { style: S.summary, 'data-testid': TID.summary },
          summaryStat(all ? t('card.totalTokens') : t('summary.tokens'), formatInteger(dataTotals.tokens), 'tokens', TOKENS.dsAccent),
          summaryStat(all ? t('card.totalCost') : t('summary.cost'), formatMoney(dataTotals.cost, viewCurrency), 'cost'),
          summaryStat(all ? t('card.totalRequests') : t('summary.requests'), t('unit.times', { value: formatInteger(dataTotals.requests) }), 'requests'),
          summaryStat(t('summary.period'), period, 'period'),
          view.loading ? h('span', { style: S.sectionHint, key: 'loading' }, t('refreshing')) : null)
      }
      function renderChart() {
        const days = viewData !== null && Array.isArray(viewData.byDay) ? viewData.byDay : []
        if (days.length === 0) return h('div', { style: S.chartEmpty, 'data-testid': TID.chart }, t('chart.empty'))
        const sorted = days.slice().sort((left, right) => left.date < right.date ? -1 : left.date > right.date ? 1 : 0)
        const max = sorted.reduce((peak, day) => Math.max(peak, Number(day.tokens) || 0), 0)
        return h('div', { 'data-testid': TID.chart },
          h('div', { style: S.chart, role: 'img', 'aria-label': t('chart.title') },
            sorted.map((day) => {
              const tokens = Number(day.tokens) || 0
              const ratio = max > 0 ? tokens / max : 0
              const tip = dsDayTipRows(day)
              return h('div', {
                key: day.date,
                style: Object.assign({}, S.chartBar, {
                  height: (ratio * 100) + '%',
                  background: 'linear-gradient(180deg, #6B85FF, #4D6BFE)',
                }),
                'aria-label': t('chart.dayHint', { date: day.date, tokens: formatInteger(tokens) }),
                onMouseEnter: (event) => showChartTip(event, day.date, tip),
                onMouseMove: (event) => showChartTip(event, day.date, tip),
                onMouseLeave: hideChartTip,
              })
            })),
          h('div', { style: S.chartAxis },
            h('span', null, sorted[0].date),
            h('span', null, sorted[sorted.length - 1].date)))
      }
      function renderKeyTable() {
        const rows = viewData !== null && Array.isArray(viewData.byKey) ? viewData.byKey : []
        return h(Section, { title: t('table.byKey') },
          h('div', { style: S.tableWrap },
            h('table', { style: S.table, 'data-testid': TID.keyTable },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, t('column.key')),
                h('th', { style: S.thNum }, t('column.tokens')),
                h('th', { style: S.thNum }, t('column.cost')),
                h('th', { style: S.thNum }, t('column.requests')))),
              h('tbody', null,
                rows.length === 0
                  ? h('tr', null, h('td', { colSpan: 4, style: S.tdEmpty }, t('table.empty')))
                  : rows.map((row) => h('tr', { key: row.key },
                    h('td', { style: S.td },
                      h('div', { style: S.cellMain }, row.key),
                      row.maskedKey ? h('div', { style: S.cellSub }, row.maskedKey) : null),
                    h('td', { style: S.tdNum }, formatInteger(row.tokens)),
                    h('td', { style: S.tdNum }, formatMoney(row.cost, viewCurrency)),
                    h('td', { style: S.tdNum }, formatInteger(row.requests))))))))
      }
      function renderModelTable() {
        const rows = viewData !== null && Array.isArray(viewData.byModel) ? viewData.byModel : []
        return h(Section, { title: t('table.byModel') },
          h('div', { style: S.tableWrap },
            h('table', { style: S.table, 'data-testid': TID.modelTable },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, t('column.model')),
                h('th', { style: S.thNum }, t('column.tokens')),
                h('th', { style: S.thNum }, t('column.cost')),
                h('th', { style: S.thNum }, t('column.requests')))),
              h('tbody', null,
                rows.length === 0
                  ? h('tr', null, h('td', { colSpan: 4, style: S.tdEmpty }, t('table.empty')))
                  : rows.map((row) => h('tr', { key: row.model },
                    h('td', { style: S.td },
                      h('div', { style: S.cellMain }, row.model === MODEL_TOOL ? t('model.tool') : row.model)),
                    h('td', { style: S.tdNum }, formatInteger(row.tokens)),
                    h('td', { style: S.tdNum }, formatMoney(row.cost, viewCurrency)),
                    h('td', { style: S.tdNum }, formatInteger(row.requests))))))))
      }
      function renderDailyTable() {
        const rows = viewData !== null && Array.isArray(viewData.byDay) ? viewData.byDay : []
        const newestFirst = rows.slice().sort((left, right) => left.date < right.date ? 1 : left.date > right.date ? -1 : 0)
        return h(Section, { title: t('table.byDay'), hint: t('filter.utcHint') },
          h('div', { style: Object.assign({}, S.tableWrap, { maxHeight: 360 }) },
            h('table', { style: S.table, 'data-testid': TID.dailyTable },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, t('column.date')),
                h('th', { style: S.thNum }, t('column.tokens')),
                h('th', { style: S.thNum }, t('column.cost')),
                h('th', { style: S.thNum }, t('column.requests')))),
              h('tbody', null,
                newestFirst.length === 0
                  ? h('tr', null, h('td', { colSpan: 4, style: S.tdEmpty }, t('table.empty')))
                  : newestFirst.map((row) => h('tr', { key: row.date },
                    h('td', { style: S.td }, row.date),
                    h('td', { style: S.tdNum }, formatInteger(row.tokens)),
                    h('td', { style: S.tdNum }, formatMoney(row.cost, viewCurrency)),
                    h('td', { style: S.tdNum }, formatInteger(row.requests))))))))
      }
      /** Combined provider table plus a stacked daily chart with per-model hover details. */
      function renderCombinedOverview() {
        const dsTotals = viewData !== null && viewData.totals !== null && typeof viewData.totals === 'object' ? viewData.totals : null
        const localTotals = localUsage !== null && localUsage.totals !== null && typeof localUsage.totals === 'object' ? localUsage.totals : null
        if (dsTotals === null && localTotals === null && glmUsage === null) return null
        const dsTokens = dsTotals === null ? null : Number(dsTotals.tokens) || 0
        const dsRequests = dsTotals === null ? null : Number(dsTotals.requests) || 0
        const blocks = new Map()
        if (localUsage !== null && Array.isArray(localUsage.byProvider)) {
          for (const block of localUsage.byProvider) blocks.set(block.provider, block)
        }
        // GLM platform usage (expense-bill export) overrides the local fold when available.
        if (glmUsage !== null && glmUsage.totals !== null && typeof glmUsage.totals === 'object') {
          blocks.set('glm', Object.assign({}, glmUsage, glmUsage.totals, { known: true }))
        }
        const localProviders = PROVIDERS.filter((provider) => provider.id !== 'deepseek')
        const platformIds = new Set(PROVIDERS.map((provider) => provider.id))
        const otherBlocks = (localUsage !== null && Array.isArray(localUsage.byProvider) ? localUsage.byProvider : [])
          .filter((block) => block.provider !== 'deepseek' && !platformIds.has(block.provider))
        let otherTokens = 0
        let otherRequests = 0
        for (const block of otherBlocks) {
          otherTokens += Number(block.tokens) || 0
          otherRequests += Number(block.requests) || 0
        }
        const hasOther = otherRequests > 0
        const metricOf = (provider) => {
          const block = blocks.get(provider.id)
          if (block !== undefined && (block.known === true || (Number(block.requests) || 0) > 0)) {
            return { known: true, tokens: Number(block.tokens) || 0, requests: Number(block.requests) || 0 }
          }
          return { known: false, tokens: null, requests: null }
        }
        const unknownProviders = localProviders.filter((provider) => !metricOf(provider).known)
        const dsMetric = { known: dsTokens !== null, tokens: dsTokens, requests: dsRequests }
        let totalTokens = dsTokens === null ? 0 : dsTokens
        let totalRequests = dsRequests === null ? 0 : dsRequests
        for (const provider of localProviders) {
          const metric = metricOf(provider)
          if (metric.known) { totalTokens += metric.tokens; totalRequests += metric.requests }
        }
        if (hasOther) { totalTokens += otherTokens; totalRequests += otherRequests }
        const period = viewData !== null && typeof viewData.from === 'string' && typeof viewData.to === 'string'
          ? viewData.from + ' ~ ' + viewData.to
          : t('summary.allTime')
        // Per-day lookups used by both the stacked bars and the hover card.
        const dsDayMap = new Map()
        if (viewData !== null && Array.isArray(viewData.byDay)) {
          for (const day of viewData.byDay) dsDayMap.set(day.date, day)
        }
        const localDayMaps = new Map()
        for (const provider of localProviders) {
          const block = blocks.get(provider.id)
          if (block === undefined || !Array.isArray(block.byDay)) continue
          const map = new Map()
          for (const day of block.byDay) map.set(day.date, day)
          localDayMaps.set(provider.id, map)
        }
        const otherDayMap = new Map()
        for (const block of otherBlocks) {
          for (const day of Array.isArray(block.byDay) ? block.byDay : []) {
            let entry = otherDayMap.get(day.date)
            if (entry === undefined) {
              entry = { tokens: 0, requests: 0, models: new Map() }
              otherDayMap.set(day.date, entry)
            }
            entry.tokens += Number(day.tokens) || 0
            entry.requests += Number(day.requests) || 0
            for (const model of Array.isArray(day.models) ? day.models : []) {
              let row = entry.models.get(model.model)
              if (row === undefined) {
                row = { model: model.model, tokens: 0, requests: 0 }
                entry.models.set(model.model, row)
              }
              row.tokens += Number(model.tokens) || 0
              row.requests += Number(model.requests) || 0
            }
          }
        }
        const days = new Map()
        const dayOf = (date) => {
          let entry = days.get(date)
          if (entry === undefined) {
            entry = { ds: 0, local: {}, other: 0 }
            days.set(date, entry)
          }
          return entry
        }
        for (const day of dsDayMap.values()) dayOf(day.date).ds = Number(day.tokens) || 0
        for (const provider of localProviders) {
          const map = localDayMaps.get(provider.id)
          if (map === undefined) continue
          for (const day of map.values()) dayOf(day.date).local[provider.id] = Number(day.tokens) || 0
        }
        for (const [date, entry] of otherDayMap) dayOf(date).other = entry.tokens
        const sorted = [...days.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1))
        const dayTotal = (entry) => {
          let total = entry.ds + entry.other
          for (const provider of localProviders) total += entry.local[provider.id] || 0
          return total
        }
        const max = sorted.reduce((peak, entry) => Math.max(peak, dayTotal(entry[1])), 0)
        /** Tooltip rows for one day: totals, then each provider with its per-model detail. */
        const dayTip = (date) => {
          const rows = []
          let tokens = 0
          let requests = 0
          const sections = []
          const dsDay = dsDayMap.get(date)
          const dayDsTokens = dsDay === undefined ? 0 : Number(dsDay.tokens) || 0
          const dayDsRequests = dsDay === undefined ? 0 : Number(dsDay.requests) || 0
          if (dayDsTokens > 0 || dayDsRequests > 0) {
            tokens += dayDsTokens
            requests += dayDsRequests
            sections.push({
              key: 'deepseek', label: t('provider.deepseek'), color: TOKENS.dsAccent,
              tokens: dayDsTokens, requests: dayDsRequests,
              models: dsDay !== undefined && Array.isArray(dsDay.models) ? dsDay.models : [],
            })
          }
          for (const provider of localProviders) {
            const day = localDayMaps.get(provider.id) === undefined ? undefined : localDayMaps.get(provider.id).get(date)
            if (day === undefined) continue
            const dayTokens = Number(day.tokens) || 0
            const dayRequests = Number(day.requests) || 0
            if (dayTokens <= 0 && dayRequests <= 0) continue
            tokens += dayTokens
            requests += dayRequests
            sections.push({
              key: provider.id, label: t(provider.labelKey), color: provider.accent,
              tokens: dayTokens, requests: dayRequests,
              models: Array.isArray(day.models) ? day.models : [],
            })
          }
          const otherDay = otherDayMap.get(date)
          if (otherDay !== undefined && (otherDay.tokens > 0 || otherDay.requests > 0)) {
            tokens += otherDay.tokens
            requests += otherDay.requests
            sections.push({
              key: 'other', label: t('combined.other'), color: TOKENS.otherAccent,
              tokens: otherDay.tokens, requests: otherDay.requests,
              models: [...otherDay.models.values()].sort((left, right) => right.tokens - left.tokens || right.requests - left.requests),
            })
          }
          if (tokens === 0 && requests === 0) {
            rows.push({ note: t('combined.dayEmpty') })
            return rows
          }
          rows.push({ label: t('combined.totalTokens'), value: formatInteger(tokens) })
          rows.push({ label: t('combined.totalRequests'), value: t('unit.times', { value: formatInteger(requests) }) })
          for (const section of sections) {
            rows.push({
              label: section.label,
              value: t('combined.cell', { tokens: formatInteger(section.tokens), calls: formatInteger(section.requests) }),
              color: section.color,
              section: true,
            })
            for (const model of section.models) rows.push(modelTipRow(model))
          }
          if (unknownProviders.length > 0) rows.push({ note: t('combined.unknownShort') })
          return rows
        }
        const tableRows = [
          { key: 'deepseek', label: t('provider.deepseek'), color: TOKENS.dsAccent, metric: dsMetric, source: t('combined.source.bill') },
          ...localProviders.map((provider) => {
            const metric = metricOf(provider)
            return {
              key: provider.id,
              label: t(provider.labelKey),
              color: provider.accent,
              metric,
              source: metric.known
                ? t(provider.id === 'glm' && glmUsage !== null ? 'combined.source.billExport' : 'combined.source.local')
                : t('combined.source.unavailable'),
            }
          }),
          ...(hasOther
            ? [{ key: 'other', label: t('combined.other'), color: TOKENS.otherAccent, metric: { known: true, tokens: otherTokens, requests: otherRequests }, source: t('combined.source.local') }]
            : []),
        ]
        return h(Section, { title: t('combined.title'), hint: t('combined.hint') },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '6px 14px', marginBottom: 8 } },
            h('span', { style: S.sectionHint }, t('summary.period') + ': ' + period)),
          h('div', { style: S.tableWrap },
            h('table', { style: S.table, 'data-testid': 'usage-combined-table' },
              h('thead', null, h('tr', null,
                h('th', { style: S.th }, t('combined.colName')),
                h('th', { style: S.thNum }, t('column.tokens')),
                h('th', { style: S.thNum }, t('column.requests')),
                h('th', { style: S.th }, t('combined.colSource')))),
              h('tbody', null,
                tableRows.map((row) => h('tr', { key: row.key },
                  h('td', { style: S.td }, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
                    h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: row.color, flex: 'none' } }),
                    row.label)),
                  h('td', { style: S.tdNum }, row.metric.known ? formatInteger(row.metric.tokens) : '—'),
                  h('td', { style: S.tdNum }, row.metric.known ? formatInteger(row.metric.requests) : '—'),
                  h('td', { style: Object.assign({}, S.td, { fontSize: 12, color: TOKENS.label3, whiteSpace: 'nowrap' }) }, row.source))),
                h('tr', { 'data-testid': 'usage-combined-total-row' },
                  h('td', { style: Object.assign({}, S.td, { fontWeight: 600, borderBottom: 'none' }) }, t('combined.total')),
                  h('td', { style: Object.assign({}, S.tdNum, { fontWeight: 600, borderBottom: 'none' }) }, formatInteger(totalTokens)),
                  h('td', { style: Object.assign({}, S.tdNum, { fontWeight: 600, borderBottom: 'none' }) }, formatInteger(totalRequests)),
                  h('td', { style: Object.assign({}, S.td, { fontSize: 12, color: TOKENS.label3, borderBottom: 'none', whiteSpace: 'nowrap' }) }, t('combined.totalHint')))))),
          unknownProviders.length === 0 ? null : h('div', { style: Object.assign({}, S.sectionHint, { marginTop: 8 }) }, t('combined.unknown')),
          sorted.length === 0 ? null : h('div', { style: { marginTop: 16 } },
            h('div', { style: Object.assign({}, S.chart, { gap: 3, justifyContent: 'flex-start' }), role: 'img', 'aria-label': t('combined.title') },
              sorted.map((entry) => {
                const date = entry[0]
                const total = dayTotal(entry[1])
                const ratio = max > 0 ? total / max : 0
                const segments = []
                if (entry[1].ds > 0) segments.push({ key: 'deepseek', value: entry[1].ds, color: TOKENS.dsAccent })
                for (const provider of localProviders) {
                  const value = entry[1].local[provider.id] || 0
                  if (value > 0) segments.push({ key: provider.id, value, color: provider.accent })
                }
                if (entry[1].other > 0) segments.push({ key: 'other', value: entry[1].other, color: TOKENS.otherAccent })
                return h('div', {
                  key: date,
                  'aria-label': t('chart.dayHint', { date, tokens: formatInteger(total) }),
                  onMouseEnter: (event) => showChartTip(event, date, dayTip(date)),
                  onMouseMove: (event) => showChartTip(event, date, dayTip(date)),
                  onMouseLeave: hideChartTip,
                  style: Object.assign({}, S.chartBar, {
                    height: (ratio * 100) + '%', maxWidth: 36, flex: '1 1 0',
                    display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
                    overflow: 'hidden', background: 'transparent',
                  }),
                }, segments.map((segment) => h('div', {
                  key: segment.key,
                  style: { height: total > 0 ? (segment.value / total) * 100 + '%' : '0%', background: segment.color },
                })))
              })),
            h('div', { style: S.chartAxis },
              h('span', null, sorted[0][0]),
              h('span', null, sorted[sorted.length - 1][0])),
            h('div', { style: { marginTop: 8, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 18px', fontSize: 12, lineHeight: '18px', color: TOKENS.label3 } },
              legendItem(TOKENS.dsAccent, t('combined.deepseek')),
              localProviders.map((provider) => legendItem(provider.accent, t(provider.labelKey))),
              hasOther ? legendItem(TOKENS.otherAccent, t('combined.other')) : null,
              h('span', { style: { color: TOKENS.label3 } }, t('combined.legend')))))
      }





      /** One usage block per non-DeepSeek platform, plus unmatched local models. */
      function renderProviderUsageSections() {
        if ((localUsage === null || typeof localUsage !== 'object') && glmUsage === null) return null
        const blocks = new Map()
        if (localUsage !== null && Array.isArray(localUsage.byProvider)) {
          for (const block of localUsage.byProvider) blocks.set(block.provider, block)
        }
        const platformIds = new Set(PROVIDERS.map((provider) => provider.id))
        const dash = '—'
        const platformSections = PROVIDERS.filter((provider) => provider.id !== 'deepseek').map((provider) => {
          const localBlock = blocks.get(provider.id) ?? null
          const platformBlock = provider.id === 'glm' && glmUsage !== null && glmUsage.totals !== null && typeof glmUsage.totals === 'object'
            ? glmUsage
            : null
          const block = platformBlock !== null ? Object.assign({}, platformBlock, platformBlock.totals) : localBlock
          const known = block !== null && (platformBlock !== null || (Number(block.requests) || 0) > 0)
          const hasOtherTokens = known && (Number(block.other) || 0) > 0
          const entry = balances !== null && balances[provider.id] !== null && typeof balances[provider.id] === 'object'
            ? balances[provider.id]
            : null
          const hints = []
          if (entry !== null && entry.available !== null && entry.available !== undefined) {
            hints.push(t('local.balanceHint', {
              value: provider.id === 'ulm' ? formatUsd(entry.available) : formatMoney2(entry.available, entry.currency || 'CNY'),
            }))
          }
          if (entry !== null && entry.totalSpend !== null && entry.totalSpend !== undefined) {
            hints.push(t('local.totalSpendHint', { value: formatMoney2(entry.totalSpend, entry.currency || 'CNY') }))
          } else if (provider.id === 'ulm') {
            hints.push(t('card.spendUnavailable', { reason: t('card.spendReason.ulm') }))
          } else if (provider.id === 'minimax') {
            hints.push(t('card.spendUnavailable', { reason: t('card.spendReason.minimax') }))
          } else {
            hints.push(t('card.spendUnavailable', { reason: t('card.spendReason.generic') }))
          }
          if (entry !== null && entry.source === 'web') hints.push(t('local.webSource'))
          else if (entry !== null && entry.source === 'api') hints.push(t('local.apiSource'))
          if (provider.id === 'minimax') {
            if (entry !== null && entry.spend30d !== null && entry.spend30d !== undefined) {
              hints.push(t('card.spend30dSub', { value: formatMoney2(entry.spend30d, entry.currency || 'CNY') }))
            }
            if (entry !== null && entry.cash !== null && entry.cash !== undefined) {
              hints.push(t('card.cashSub', { value: formatMoney2(entry.cash, entry.currency || 'CNY') }))
            }
          }
          if (provider.id === 'glm' && platformBlock !== null) {
            hints.push(t('local.glmBillSource'))
            const months = platformBlock.coverage !== null && platformBlock.coverage !== undefined && Array.isArray(platformBlock.coverage.months)
              ? platformBlock.coverage.months
              : []
            if (months.length > 0) hints.push(t('local.glmBillCoverage', { months: months[0] + ' ~ ' + months[months.length - 1] }))
            if (platformBlock.coverage !== null && platformBlock.coverage !== undefined && typeof platformBlock.coverage.lastDate === 'string') {
              hints.push(t('local.glmBillUntil', { date: platformBlock.coverage.lastDate }))
            }
          } else {
            if (provider.id === 'glm' || provider.id === 'kimi') hints.push(t('local.platformNoTokens'))
            hints.push(t('local.localSource'))
          }
          const summary = h('div', { style: S.summary },
            summaryStat(t('summary.tokens'), known ? formatInteger(block.tokens) : dash, 'tokens', provider.accent),
            summaryStat(t('column.input'), known ? formatInteger(block.input) : dash, 'input'),
            summaryStat(t('column.output'), known ? formatInteger(block.output) : dash, 'output'),
            summaryStat(t('column.cache'), known ? formatInteger(block.cache) : dash, 'cache'),
            hasOtherTokens ? summaryStat(t('column.otherTokens'), formatInteger(block.other), 'other', provider.accent) : null,
            summaryStat(t('summary.requests'), known ? t('unit.times', { value: formatInteger(block.requests) }) : dash, 'requests'))
          const emptyNote = known
            ? null
            : h('div', { style: Object.assign({}, S.sectionHint, { marginTop: 8 }) },
              provider.id === 'glm' || provider.id === 'kimi'
                ? t('local.noData') + ' · ' + t('local.noDataPlatform')
                : t('local.noData'))
          return h(Section, { key: provider.id, title: t(provider.labelKey), hint: hints.join(' · '), accent: provider.id },
            summary,
            emptyNote,
            !known || !Array.isArray(block.byDay) || block.byDay.length === 0 ? null : h('div', { style: { marginTop: 12 } },
              h('div', { style: Object.assign({}, S.chart, { gap: 4, justifyContent: 'flex-start' }), role: 'img', 'aria-label': t(provider.labelKey) },
                block.byDay.map((day) => {
                  const tokens = Number(day.tokens) || 0
                  const requests = Number(day.requests) || 0
                  const peak = block.byDay.reduce((value, item) => Math.max(value, Number(item.tokens) || 0), 0)
                  const dayTipRows = [
                    { label: t('summary.tokens'), value: formatInteger(tokens), color: provider.accent },
                    { label: t('summary.requests'), value: t('unit.times', { value: formatInteger(requests) }) },
                  ]
                  for (const model of Array.isArray(day.models) ? day.models : []) dayTipRows.push(modelTipRow(model))
                  return h('div', {
                    key: day.date,
                    'aria-label': t('chart.dayHint', { date: day.date, tokens: formatInteger(tokens) }),
                    onMouseEnter: (event) => showChartTip(event, day.date, dayTipRows),
                    onMouseMove: (event) => showChartTip(event, day.date, dayTipRows),
                    onMouseLeave: hideChartTip,
                    style: Object.assign({}, S.chartBar, {
                      height: (peak > 0 ? (tokens / peak) * 100 : 0) + '%', maxWidth: 36, flex: '1 1 0',
                      background: provider.accent,
                    }),
                  })
                })),
              h('div', { style: S.chartAxis },
                h('span', null, block.byDay[0].date),
                h('span', null, block.byDay[block.byDay.length - 1].date))),
            !known || !Array.isArray(block.byModel) ? null : h('div', { style: Object.assign({}, S.tableWrap, { marginTop: 12 }) },
              h('table', { style: S.table },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th }, t('column.model')),
                  h('th', { style: S.thNum }, t('column.tokens')),
                  h('th', { style: S.thNum }, t('column.input')),
                  h('th', { style: S.thNum }, t('column.output')),
                  h('th', { style: S.thNum }, t('column.cache')),
                  hasOtherTokens ? h('th', { style: S.thNum }, t('column.otherTokens')) : null,
                  h('th', { style: S.thNum }, t('column.requests')))),
                h('tbody', null, block.byModel.map((row) => h('tr', { key: row.model },
                  h('td', { style: S.td }, h('div', { style: S.cellMain }, row.model)),
                  h('td', { style: S.tdNum }, formatInteger(row.tokens)),
                  h('td', { style: S.tdNum }, formatInteger(row.input)),
                  h('td', { style: S.tdNum }, formatInteger(row.output)),
                  h('td', { style: S.tdNum }, formatInteger(row.cache)),
                  hasOtherTokens ? h('td', { style: S.tdNum }, formatInteger(row.other)) : null,
                  h('td', { style: S.tdNum }, formatInteger(row.requests))))))))
        })

        const otherBlocks = (localUsage !== null && Array.isArray(localUsage.byProvider) ? localUsage.byProvider : [])
          .filter((block) => block.provider !== 'deepseek' && !platformIds.has(block.provider))
        const otherTotals = { tokens: 0, input: 0, output: 0, cache: 0, requests: 0 }
        const otherRows = []
        for (const block of otherBlocks) {
          otherTotals.tokens += Number(block.tokens) || 0
          otherTotals.input += Number(block.input) || 0
          otherTotals.output += Number(block.output) || 0
          otherTotals.cache += Number(block.cache) || 0
          otherTotals.requests += Number(block.requests) || 0
          for (const row of Array.isArray(block.byModel) ? block.byModel : []) {
            otherRows.push({
              key: block.provider + '/' + row.model, provider: block.provider, model: row.model,
              tokens: row.tokens, input: row.input, output: row.output, cache: row.cache, requests: row.requests,
            })
          }
        }
        let otherSection = null
        if (otherTotals.requests > 0) {
          otherRows.sort((left, right) => (Number(right.tokens) || 0) - (Number(left.tokens) || 0))
          otherSection = h(Section, { key: 'other', title: t('local.otherTitle'), hint: t('local.otherHint') },
            h('div', { style: S.summary },
              summaryStat(t('summary.tokens'), formatInteger(otherTotals.tokens), 'tokens', TOKENS.otherAccent),
              summaryStat(t('column.input'), formatInteger(otherTotals.input), 'input'),
              summaryStat(t('column.output'), formatInteger(otherTotals.output), 'output'),
              summaryStat(t('column.cache'), formatInteger(otherTotals.cache), 'cache'),
              summaryStat(t('summary.requests'), t('unit.times', { value: formatInteger(otherTotals.requests) }), 'requests')),
            otherRows.length === 0 ? null : h('div', { style: Object.assign({}, S.tableWrap, { marginTop: 12 }) },
              h('table', { style: S.table },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th }, t('column.model')),
                  h('th', { style: S.thNum }, t('column.tokens')),
                  h('th', { style: S.thNum }, t('column.input')),
                  h('th', { style: S.thNum }, t('column.output')),
                  h('th', { style: S.thNum }, t('column.cache')),
                  h('th', { style: S.thNum }, t('column.requests')))),
                h('tbody', null, otherRows.map((row) => h('tr', { key: row.key },
                  h('td', { style: S.td }, h('div', { style: S.cellMain }, row.model), h('div', { style: S.cellSub }, row.provider)),
                  h('td', { style: S.tdNum }, formatInteger(row.tokens)),
                  h('td', { style: S.tdNum }, formatInteger(row.input)),
                  h('td', { style: S.tdNum }, formatInteger(row.output)),
                  h('td', { style: S.tdNum }, formatInteger(row.cache)),
                  h('td', { style: S.tdNum }, formatInteger(row.requests))))))))
        }
        return [platformSections, otherSection]
      }



      function renderCards() {
        const dsSpend = totals !== null && totals.cost !== undefined && Number.isFinite(Number(totals.cost))
          ? formatMoney(Number(totals.cost), currency)
          : '—'
        return h('div', { style: S.cards }, PROVIDERS.map((provider) => {
          const entry = balances !== null && balances[provider.id] !== null && typeof balances[provider.id] === 'object'
            ? balances[provider.id]
            : null
          let value = '—'
          let sub = t('card.balanceUnavailable')
          let danger = false
          if (entry !== null) {
            danger = entry.low === true
            if (provider.id === 'deepseek') {
              value = formatBalance(entry.total, entry.currency || 'CNY')
              sub = t('card.dsSub', { spend: dsSpend, bonus: formatBalance(entry.bonus, entry.currency || 'CNY') })
            } else if (provider.id === 'ulm') {
              value = entry.available === null || entry.available === undefined ? '—' : formatUsd(entry.available)
              const spend = t('card.spendUnavailable', { reason: t('card.spendReason.ulm') })
              sub = entry.low === true ? t('card.ulmLow') + ' · ' + spend : spend
            } else {
              value = entry.available === null || entry.available === undefined ? '—' : formatMoney2(entry.available, entry.currency || 'CNY')
              const parts = []
              if (entry.totalSpend !== null && entry.totalSpend !== undefined) {
                parts.push(t('card.totalSpendSub', { value: formatMoney2(entry.totalSpend, entry.currency || 'CNY') }))
              } else {
                parts.push(t('card.spendUnavailable', {
                  reason: t(provider.id === 'minimax' ? 'card.spendReason.minimax' : 'card.spendReason.generic'),
                }))
              }
              if (provider.id === 'minimax') {
                if (entry.spend30d !== null && entry.spend30d !== undefined) {
                  parts.push(t('card.spend30dSub', { value: formatMoney2(entry.spend30d, entry.currency || 'CNY') }))
                }
              } else if (entry.cash !== null && entry.cash !== undefined) {
                parts.push(t('card.cashSub', { value: formatMoney2(entry.cash, entry.currency || 'CNY') }))
              }
              sub = parts.join(' · ')
            }
          }
          return h(StatCard, {
            key: provider.id,
            label: t(provider.cardLabelKey),
            value,
            sub,
            danger,
            accent: provider.id,
          })
        }))
      }


      function renderFilterBar() {
        const hint = allTime !== null && typeof allTime.firstDate === 'string' && allTime.firstDate !== ''
          ? t('filter.sinceFirst', { date: allTime.firstDate })
          : null
        return h('div', { style: S.filterBar },
          h(Field, { label: t('filter.range') },
            h('select', {
              'data-testid': TID.preset,
              value: preset,
              onChange: onPresetChange,
              style: S.control,
              'aria-label': t('filter.range'),
            }, PRESETS.map((item) => h('option', { key: item.id, value: item.id }, t(item.labelKey))))),
          preset === 'custom' ? h(Field, { label: t('filter.from') },
            h('input', {
              type: 'date',
              'data-testid': TID.rangeFrom,
              value: customFrom,
              onChange: (event) => setCustomFrom(event.target.value),
              style: S.control,
              'aria-label': t('filter.from'),
            })) : null,
          preset === 'custom' ? h(Field, { label: t('filter.to') },
            h('input', {
              type: 'date',
              'data-testid': TID.rangeTo,
              value: customTo,
              onChange: (event) => setCustomTo(event.target.value),
              style: S.control,
              'aria-label': t('filter.to'),
            })) : null,
          preset === 'custom' ? h(UiButton, { variant: 'primary', onClick: onApplyRange, testId: TID.applyRange }, t('filter.apply')) : null,
          h(Field, { label: t('filter.key') },
            h('select', {
              'data-testid': TID.keySelect,
              value: keyFilter,
              onChange: onKeyChange,
              style: S.control,
              'aria-label': t('filter.key'),
            },
              h('option', { value: '' }, t('filter.all')),
              keyOptions.map((name) => h('option', { key: name, value: name }, name)))),
          h(Field, { label: t('filter.model') },
            h('select', {
              'data-testid': TID.modelSelect,
              value: modelFilter,
              onChange: onModelChange,
              style: S.control,
              'aria-label': t('filter.model'),
            },
              h('option', { value: '' }, t('filter.all')),
              modelOptions.map((name) => h('option', { key: name, value: name }, name === MODEL_TOOL ? t('model.tool') : name)))),
          h('div', { style: S.filterHint },
            h('span', null, t('filter.utcHint')),
            preset === 'all' && hint !== null ? h('span', { style: S.dot }, '·') : null,
            preset === 'all' && hint !== null ? h('span', null, hint) : null),
          customError === '' ? null : h('div', { style: S.fieldError }, t(customError)))
      }

      let body
      if (phase === 'loading') {
        body = h(StatusPanel, { icon: h(Spinner), title: t('loading') })
      } else if (phase === 'syncing') {
        body = h(StatusPanel, { icon: h(Spinner), title: t('syncing.title'), hint: t('syncing.hint') })
      } else if (phase === 'error') {
        body = h(StatusPanel, {
          icon: h(WarningIcon, { size: 22 }),
          danger: true,
          title: t('error.title'),
          hint: describeError(bootError),
        }, h(UiButton, { variant: 'outline', onClick: boot }, t('error.retry')))
      } else if (phase === 'signed_out') {
        body = h(StatusPanel, {
          icon: h(WalletIcon, { size: 22 }),
          title: t('signedOut.title'),
          hint: t('signedOut.hint'),
        }, h(UiButton, { variant: 'outline', onClick: boot }, t('signedOut.recheck')))
      } else {
        body = h('div', null,
          staleError === null ? null : renderBanner(t('status.stalePrefix', { message: describeError(staleError) }), false),
          refreshError === null ? null : renderBanner(describeError(refreshError), true),
          // Merged DeepSeek + UncensoredLLM totals occupy the very top of the page.
          renderCombinedOverview(),
          renderCards(),
          h('div', { style: Object.assign({}, S.sectionHint, { marginTop: 8 }) }, t('balance.providersNote')),
          h('div', { style: Object.assign({}, S.sectionHint, { marginTop: 4 }) }, t('data.rulesNote')),
          renderFilterBar(),
          view.error !== null && viewData === null
            ? h(StatusPanel, {
              icon: h(WarningIcon, { size: 22 }),
              danger: true,
              title: t('error.title'),
              hint: describeError(view.error),
            }, h(UiButton, { variant: 'outline', onClick: () => reloadView() }, t('error.retry')))
            : h('div', null,
              h(Section, { title: t('provider.deepseek'), hint: t('provider.deepseekHint'), accent: 'ds' },
                renderSummary(),
                h(Section, { title: t('chart.title'), hint: t('filter.utcHint') }, renderChart()),
                renderKeyTable(),
                renderModelTable(),
                renderDailyTable()),
              renderProviderUsageSections()))
      }

      return h('section', { style: S.page, 'data-testid': TID.root, 'aria-busy': phase === 'loading' || phase === 'syncing' || view.loading },
        h('div', { style: S.pageInner },
          renderHeader(),
          body,
          renderChartTip()))
    }

    /** Registers the sidebar-foot entry and the global usage panel. */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'deepseek-usage: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'deepseek-usage-balance',
        order: 10,
        locale: NS,
        label: () => t('footer.label'),
        inject: () => ({ onSelect: () => ctx.layout.selectPanel(PANEL_ID) }),
      }, UsageFooterAction))
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => ({ onBack: () => ctx.layout.selectPanel(null) }),
      }, UsagePage))
    }

    return {
      inject: ['slots', 'layout', 'locale'],
      apply,
    }
  },
})
