// Client half of the 会话费用 (session cost) bundle: a chip under the composer
// showing the current Session's accumulated estimated cost in CNY. Clicking it
// opens a per-model breakdown. The Host half (index.js) replays the durable
// Session log per provider/model and prices each call; this module only renders
// and formats. Prices live in the Host half so the estimate matches the log
// fold even when a Session switched models mid-way.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-token-usage-display',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const NS = 'token-usage-display'
    /** Same-origin Host route implemented by the Node half of the bundle. */
    const ROUTE = '/dsh-token-usage/session-cost'
    /** Preferred popover width in CSS pixels. */
    const POPOVER_WIDTH = 320
    /** How many times a lagging Host read is retried before accepting the answer. */
    const MISMATCH_RETRIES = 2
    /** Delay before one lagging-Host retry, in milliseconds. */
    const MISMATCH_RETRY_DELAY_MS = 350
    /** Friendly names for routes whose model id is terse. */
    const MODEL_LABELS = {
      'deepseek-flash': 'DeepSeek V4.1 Flash',
      'deepseek-v4-pro': 'DeepSeek V4 Pro',
    }

    const zh = {
      'cost.title': '本会话累计费用估算',
      'cost.chipTitle': '点击查看本会话各模型费用明细',
      'cost.dialogLabel': '本会话各模型费用明细',
      'cost.loading': '正在计算费用明细…',
      'cost.unavailable': '费用明细暂不可用',
      'cost.retry': '重试',
      'cost.empty': '本会话还没有产生模型调用。',
      'cost.estimated': '估算',
      'cost.free': '免费',
      'cost.unpriced': '未定价',
      'cost.local': '本地模型',
      'cost.calls': '{n} 次调用',
      'cost.peakCalls': '含高峰 {n} 次',
      'cost.provider': '{provider}',
      'cost.token.input': '输入 {v}',
      'cost.token.cacheRead': '缓存命中 {v}',
      'cost.token.cacheWrite': '缓存写入 {v}',
      'cost.token.output': '输出 {v}',
      'cost.notePrices': '按各模型官网 / 目录单价估算（{date}），仅供参考，非账单。',
      'cost.notePeak': 'DeepSeek 按调用时刻计价：工作日 9–12、14–18（北京时间）为高峰，按闲时的 2 倍计。',
      'cost.noteLocal': '本地部署模型按 ¥0 计费；未配置单价的模型不计入合计。',
      'cost.noteUnpriced': '有 {n} 个模型未配置单价，未计入合计。',
      'cost.noteStale': '刷新明细失败，当前显示的是上次结果。',
      'cost.retryFailed': '刷新失败。',
    }
    const en = {
      'cost.title': 'Estimated cost of this session',
      'cost.chipTitle': 'Click for the per-model cost of this session',
      'cost.dialogLabel': 'Per-model cost of this session',
      'cost.loading': 'Calculating the cost breakdown…',
      'cost.unavailable': 'Cost breakdown is unavailable',
      'cost.retry': 'Retry',
      'cost.empty': 'This session has no model calls yet.',
      'cost.estimated': 'estimate',
      'cost.free': 'Free',
      'cost.unpriced': 'Unpriced',
      'cost.local': 'Local model',
      'cost.calls': '{n} calls',
      'cost.peakCalls': '{n} in peak hours',
      'cost.provider': '{provider}',
      'cost.token.input': 'input {v}',
      'cost.token.cacheRead': 'cache hit {v}',
      'cost.token.cacheWrite': 'cache write {v}',
      'cost.token.output': 'output {v}',
      'cost.notePrices': 'Estimated from official / catalog list prices per model ({date}); for reference only, not an invoice.',
      'cost.notePeak': 'DeepSeek is priced by call time: weekday 09:00–12:00 and 14:00–18:00 Beijing time are peak hours at 2× the off-peak rate.',
      'cost.noteLocal': 'Models on local deployments are billed at ¥0; models without a configured price are left out of the total.',
      'cost.noteUnpriced': '{n} models have no configured price and are left out of the total.',
      'cost.noteStale': 'Refreshing the breakdown failed; showing the previous result.',
      'cost.retryFailed': 'Refresh failed.',
    }

    /** Compact token counts: 123, 12.3K, 1.23M. */
    function formatCount(value) {
      const n = Number(value) || 0
      if (n < 1000) return String(Math.round(n))
      if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 2 : 1) + 'K'
      return (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + 'M'
    }

    /** Compact CNY amount with an explicit currency sign. */
    function formatCny(value) {
      const n = Number(value)
      if (!Number.isFinite(n)) return '¥—'
      if (n === 0) return '¥0.00'
      if (n < 0.0001) return '<¥0.0001'
      if (n < 0.01) return '¥' + n.toFixed(4)
      if (n < 10) return '¥' + n.toFixed(3)
      if (n < 1000) return '¥' + n.toFixed(2)
      return '¥' + n.toFixed(0)
    }

    /** Display name of one model row. */
    function modelLabel(model) {
      return MODEL_LABELS[model.model] || model.model
    }

    /** One-line token summary of a model row. */
    function tokenSummary(model, t) {
      const parts = [t('cost.token.input', { v: formatCount(model.inputTokens) })]
      if (model.cacheReadTokens > 0) parts.push(t('cost.token.cacheRead', { v: formatCount(model.cacheReadTokens) }))
      if (model.cacheWriteTokens > 0) parts.push(t('cost.token.cacheWrite', { v: formatCount(model.cacheWriteTokens) }))
      parts.push(t('cost.token.output', { v: formatCount(model.outputTokens) }))
      return parts.join(' · ')
    }

    /** Right-hand cost cell of a model row. */
    function costText(model, t) {
      if (model.cost === null) return t('cost.unpriced')
      if (model.free === true) return t('cost.free')
      return '≈' + formatCny(model.cost)
    }

    const S = {
      panel: {
        background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2))',
        color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-lg, 12px)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.18)',
        padding: '12px 14px',
        fontFamily: 'var(--dsw-font-family, inherit)',
        fontSize: '12px',
        lineHeight: '1.5',
        maxHeight: '60vh',
        overflowY: 'auto',
        boxSizing: 'border-box',
      },
      header: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '8px',
        marginBottom: '8px',
      },
      title: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
      total: { fontSize: '20px', fontWeight: 650, fontVariantNumeric: 'tabular-nums', marginTop: '2px' },
      row: {
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '7px 0',
        borderTop: '1px solid var(--dsw-alias-border-l1)',
      },
      rowMain: { minWidth: 0, flex: 1 },
      rowName: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' },
      rowModel: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' },
      rowProvider: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      rowMeta: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', marginTop: '1px' },
      rowTokens: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
      rowCost: { flex: 'none', fontVariantNumeric: 'tabular-nums', fontWeight: 600, whiteSpace: 'nowrap' },
      notes: { marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', display: 'grid', gap: '3px' },
      note: { margin: 0 },
      stateRow: { color: 'var(--dsw-alias-label-secondary)', padding: '4px 0' },
      retryButton: {
        marginTop: '8px',
        padding: '3px 10px',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        cursor: 'pointer',
      },
    }

    /**
     * Anchor the popover to the chip. Above the chip unless it sits near the top.
     * @param {{ left: number, right: number, top: number, bottom: number } | null} anchor Chip viewport rect.
     * @returns {object} inline position styles for the fixed panel.
     */
    function panelPosition(anchor) {
      const margin = 8
      const gap = 8
      const viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1024
      const viewportHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 768
      const width = Math.min(POPOVER_WIDTH, Math.max(240, viewportWidth - margin * 2))
      const left = anchor === null
        ? margin
        : Math.max(margin, Math.min(anchor.left, viewportWidth - width - margin))
      if (anchor === null || anchor.top > 240) {
        return {
          position: 'fixed',
          left: left + 'px',
          bottom: anchor === null ? margin + 'px' : (viewportHeight - anchor.top + gap) + 'px',
          width: width + 'px',
          zIndex: 2147483000,
        }
      }
      return {
        position: 'fixed',
        left: left + 'px',
        top: (anchor.bottom + gap) + 'px',
        width: width + 'px',
        zIndex: 2147483000,
      }
    }

    /**
     * Composer-dock chip: the Session's estimated total cost; click for per-model detail.
     * @param {object} props Slot props: `sessionId`, `t`, and the `useProjection` hook.
     */
    function SessionCostIndicator(props) {
      const { sessionId, t } = props
      const usage = props.useProjection('tokenUsage')
      const bucket = usage !== null && typeof usage === 'object'
        ? {
          input: Number(usage.uncachedInputTokens) || 0,
          output: Number(usage.outputTokens) || 0,
          cacheRead: Number(usage.cacheReadTokens) || 0,
          cacheWrite: Number(usage.cacheWriteTokens) || 0,
        }
        : null
      const hasUsage = bucket !== null && (bucket.input + bucket.output + bucket.cacheRead + bucket.cacheWrite) > 0
      const sig = bucket === null ? '' : [bucket.input, bucket.output, bucket.cacheRead, bucket.cacheWrite].join('-')
      const expectedTotal = bucket === null ? 0 : bucket.input + bucket.output + bucket.cacheRead + bucket.cacheWrite

      const [data, setData] = React.useState(null)
      const [status, setStatus] = React.useState('idle')
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [tick, setTick] = React.useState(0)
      const [retry, setRetry] = React.useState(0)
      const [hover, setHover] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const chipRef = React.useRef(null)
      const popoverRef = React.useRef(null)
      const mismatchRef = React.useRef({ sig: '', tries: 0 })

      React.useEffect(() => {
        setData(null)
        setStatus('idle')
        setOpen(false)
      }, [sessionId])

      React.useEffect(() => {
        if (!hasUsage || typeof sessionId !== 'string' || sessionId === '') {
          setData(null)
          setStatus('idle')
          return undefined
        }
        if (mismatchRef.current.sig !== sig) mismatchRef.current = { sig, tries: 0 }
        let cancelled = false
        const controller = new AbortController()
        setStatus((previous) => (previous === 'ready' ? 'ready' : 'loading'))
        const url = ROUTE + '?sessionId=' + encodeURIComponent(sessionId) + '&sig=' + encodeURIComponent(sig)
        window.fetch(url, {
          signal: controller.signal,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { accept: 'application/json' },
        }).then((response) => response.json().catch(() => null).then((body) => {
          if (!response.ok || body === null || typeof body !== 'object' || body.ok !== true) {
            throw new Error('cost request failed')
          }
          return body
        })).then((body) => {
          if (cancelled) return
          setData(body)
          setStatus('ready')
          const got = body.totals !== null && typeof body.totals === 'object' ? body.totals : {}
          const exact = Number(got.inputTokens) === bucket.input
            && Number(got.outputTokens) === bucket.output
            && Number(got.cacheReadTokens) === bucket.cacheRead
            && Number(got.cacheWriteTokens) === bucket.cacheWrite
          const gotTotal = Number(got.totalTokens) || 0
          if (!exact && gotTotal < expectedTotal && mismatchRef.current.sig === sig && mismatchRef.current.tries < MISMATCH_RETRIES) {
            // The durable log had not caught up with the projection yet; ask again.
            mismatchRef.current.tries += 1
            window.setTimeout(() => { if (!cancelled) setRetry((value) => value + 1) }, MISMATCH_RETRY_DELAY_MS)
            return
          }
          if (!exact && gotTotal < expectedTotal) {
            console.warn('[token-usage-display] token totals behind the tokenUsage projection', {
              expected: bucket, got: { inputTokens: got.inputTokens, outputTokens: got.outputTokens, cacheReadTokens: got.cacheReadTokens, cacheWriteTokens: got.cacheWriteTokens },
            })
          }
        }).catch((error) => {
          if (cancelled) return
          if (error !== null && typeof error === 'object' && error.name === 'AbortError') return
          setStatus('error')
        })
        return () => {
          cancelled = true
          controller.abort()
        }
      }, [sessionId, sig, hasUsage, tick, retry])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (target instanceof Node) {
            if (popoverRef.current !== null && popoverRef.current.contains(target)) return
            if (chipRef.current !== null && chipRef.current.contains(target)) return
          }
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            setOpen(false)
          }
        }
        const onViewport = () => setOpen(false)
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', onViewport)
        window.addEventListener('scroll', onViewport, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', onViewport)
          window.removeEventListener('scroll', onViewport, true)
        }
      }, [open])

      if (!hasUsage) return null

      const state = data !== null && data.sessionId === sessionId ? data : null
      const total = state === null ? null : Number(state.totalCost) || 0
      const chipText = state !== null
        ? '≈' + formatCny(total)
        : status === 'error'
          ? '≈¥—'
          : '≈¥…'
      const chipTitle = t('cost.chipTitle')

      const toggle = () => {
        if (open) {
          setOpen(false)
          return
        }
        const node = chipRef.current
        const rect = node !== null && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
        setAnchor(rect === null ? null : { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })
        setOpen(true)
        setTick((value) => value + 1)
      }

      const chip = h('button', {
        ref: chipRef,
        type: 'button',
        'data-dsh-token-cost-chip': '',
        'aria-label': chipTitle,
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : undefined,
        title: chipTitle,
        onClick: toggle,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        style: {
          margin: '0 0 0 8px',
          padding: '1px 6px',
          border: 'none',
          borderRadius: 'var(--dsw-radius-sm, 6px)',
          background: hover || open ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
          color: hover || open ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)',
          font: 'inherit',
          fontSize: '12px',
          lineHeight: '16px',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
          outline: 'none',
          boxShadow: focused ? '0 0 0 var(--dsw-focus-ring-width, 2px) var(--dsw-focus-ring-color, currentColor)' : 'none',
        },
      }, chipText)

      if (!open) return chip

      const rows = state === null
        ? []
        : state.models.map((model) => {
          const meta = [t('cost.provider', { provider: model.provider }), t('cost.calls', { n: model.calls })]
          if (model.peakCalls > 0) meta.push(t('cost.peakCalls', { n: model.peakCalls }))
          const costColor = model.cost === null || model.free === true
            ? 'var(--dsw-alias-label-tertiary)'
            : 'var(--dsw-alias-label-primary)'
          return h('div', { key: model.provider + '/' + model.model, style: S.row },
            h('div', { style: S.rowMain },
              h('div', { style: S.rowName },
                h('span', { style: S.rowModel, title: model.provider + '/' + model.model }, modelLabel(model)),
                model.free === true ? h('span', { style: S.rowProvider }, t('cost.local')) : null),
              h('div', { style: S.rowMeta }, meta.join(' · ')),
              h('div', { style: S.rowTokens }, tokenSummary(model, t))),
            h('div', { style: Object.assign({}, S.rowCost, { color: costColor }) }, costText(model, t)))
        })

      const unpricedCount = state === null ? 0 : state.models.filter((model) => model.cost === null).length
      let body
      if (state === null && status === 'error') {
        body = h('div', { style: S.stateRow },
          h('div', null, t('cost.unavailable')),
          h('button', { type: 'button', style: S.retryButton, onClick: () => { setRetry((value) => value + 1) } }, t('cost.retry')))
      } else if (state === null) {
        body = h('div', { style: S.stateRow }, t('cost.loading'))
      } else if (rows.length === 0) {
        body = h('div', { style: S.stateRow }, t('cost.empty'))
      } else {
        body = h(React.Fragment, null,
          rows,
          h('div', { style: S.notes },
            h('div', { style: S.note }, t('cost.notePrices', { date: String(state.pricesAsOf || '') })),
            h('div', { style: S.note }, t('cost.notePeak')),
            h('div', { style: S.note }, t('cost.noteLocal')),
            unpricedCount > 0 ? h('div', { style: S.note }, t('cost.noteUnpriced', { n: unpricedCount })) : null,
            status === 'error' ? h('div', { style: S.note }, t('cost.noteStale')) : null))
      }

      const panel = h('div', {
        ref: popoverRef,
        role: 'dialog',
        'aria-label': t('cost.dialogLabel'),
        'data-dsh-token-cost-panel': '',
        style: Object.assign({}, S.panel, panelPosition(anchor)),
      },
        h('div', { style: S.header },
          h('div', null,
            h('div', { style: S.title }, t('cost.title')),
            h('div', { style: S.total }, state === null ? '≈¥…' : '≈' + formatCny(total))),
          h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, t('cost.estimated'))),
        body)

      return h(React.Fragment, null,
        chip,
        ReactDOM.createPortal(panel, document.body))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'token-usage-display: dictionaries')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'token-usage-display',
          order: 2,
          locale: NS,
        }, SessionCostIndicator))
      },
    }
  },
})
