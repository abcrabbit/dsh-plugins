/**
 * Host half of the 会话费用 (session cost) bundle.
 *
 * The Client half shows one number under the composer: the estimated CNY cost
 * accumulated by the current Session. Because a Session may switch models (or
 * mix a cloud model with a local one), the amount cannot be derived from the
 * Session's aggregate `tokenUsage` projection alone. This Host half replays the
 * durable Session log the same way `@deepseek-ai/dsh-token-meter` folds
 * `tokenUsage` (assistant settlements, replacement within one step, retries),
 * but keeps the buckets per provider/model route and prices each attempt at its
 * own time. The Client fetches the result from {@link ROUTE_PATH}.
 *
 * Price policy (CNY per 1M tokens, catalog of 2026-12-14):
 *  - DeepSeek official (`deepseek-account`, `deepseek-official`, `deepseek*`):
 *    off-peak base price; calls inside Beijing weekday peak windows
 *    (09:00-12:00, 14:00-18:00) are billed at 2x, matching the official
 *    peak/off-peak schedule. Cache writes are charged at the input price.
 *  - MiniMax official (`minimax-cn`, `minimax*`): MiniMax-M4 / M3.1-Flash.
 *  - UncensoredLLM (`uncensoredllm`): USD catalog converted at
 *    1 USD = 6.687954 CNY (the rate used in the 2026-12-14 price snapshot).
 *  - Local / self-hosted routes (`local*`, `ollama*`, `lmstudio*`, `vllm*`): 0.
 *    Extra free providers can be listed in `config.freeProviders`.
 *  - Anything else is reported as unpriced and left out of the total; a price
 *    can be added through the plugin row's `config.prices` (see README).
 *
 * This is an estimate for display, not an invoice. It never calls a model.
 */

/** Exact route the Client fetches the per-model breakdown from. */
const ROUTE_PATH = '/dsh-token-usage/session-cost'
/** FX rate used to convert the USD UncensoredLLM catalog (2026-12-14). */
const CNY_PER_USD = 6.687954
/** Catalog date shown next to the estimate. */
const PRICES_AS_OF = '2026-12-14'
/** Upper bound on cached Session answers kept in memory. */
const CACHE_LIMIT = 24
/** A cached answer stays fresh for this long. */
const CACHE_TTL_MS = 10 * 60 * 1000

/**
 * DeepSeek official CNY prices per 1M tokens at off-peak (peak = 2x).
 * Source: https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 */
const DEEPSEEK_CNY = {
  'deepseek-flash': { input: 1, cacheRead: 0.02, output: 4, peakMultiplier: 2 },
  'deepseek-v4-pro': { input: 4.5, cacheRead: 0.15, output: 13.5, peakMultiplier: 2 },
}

/** MiniMax official CNY prices per 1M tokens. Source: https://platform.minimax.cn/docs/pricing/overview */
const MINIMAX_CNY = {
  'MiniMax-M4': { input: 5, cacheRead: 0.3, output: 20 },
  'MiniMax-M3.1-Flash': { input: 1, cacheRead: 0.1, output: 4 },
}

/**
 * UncensoredLLM catalog in USD per 1M tokens.
 * Source: https://uncensoredllm.ai/pricing-index.json (as_of 2026-12-14).
 */
const UNCENSORED_LLM_USD = {
  'glm-5.3-flash-uncensored': { input: 0.121072, cacheRead: 0.012108, output: 0.423752 },
  'glm-5.3-flash-abliterated': { input: 0.4656, cacheRead: 0.1552, output: 1.94 },
  'glm-5.3-uncensored': { input: 0.3243, cacheRead: 0.091885, output: 0.9729 },
  'minimax-m3.1-flash-uncensored': { input: 0.0423, cacheRead: 0.00423, output: 0.1692 },
  'gpt-5.6-luna-uncensored': { input: 0.06, cacheRead: 0.006668, output: 0.36 },
  'gpt-6-luna-uncensored': { input: 0.0625, cacheRead: 0.0125, output: 0.2 },
  'claude-haiku-5-5-uncensored': { input: 0.073529, cacheRead: 0.008824, output: 0.4 },
  'muse-spark-1.3-contributor-uncensored': { input: 0.15, cacheRead: 0.003, output: 0.3 },
  'gemma-4-12b-starry-ocean': { input: 0.175, cacheRead: 0.0875, output: 0.875 },
}

/** The same UncensoredLLM catalog in CNY per 1M tokens. */
const UNCENSORED_LLM_CNY = Object.fromEntries(
  Object.entries(UNCENSORED_LLM_USD).map(([model, price]) => [model, {
    input: price.input * CNY_PER_USD,
    cacheRead: price.cacheRead * CNY_PER_USD,
    output: price.output * CNY_PER_USD,
  }]),
)

/** Local or self-hosted deployments bill no money per token. */
const FREE_PROVIDER_NAMES = ['ollama', 'lmstudio', 'vllm']
const FREE_PREFIXES = ['local', 'ollama', 'lmstudio', 'vllm']

/**
 * @typedef {object} RoutePrice
 * @property {number} input CNY per 1M uncached input tokens.
 * @property {number} cacheRead CNY per 1M cache-read input tokens.
 * @property {number} cacheWrite CNY per 1M cache-write input tokens.
 * @property {number} output CNY per 1M output tokens.
 * @property {number} peakMultiplier Multiplier applied to calls in a peak window.
 */

/**
 * Resolve one route's price from overrides and the built-in catalog.
 * @param {string} provider Provider route id.
 * @param {string} model Model id.
 * @param {{ prices?: Record<string, unknown>, freeProviders?: readonly string[] }} options Normalized options.
 * @returns {{ free: true, peakMultiplier: 0 } | RoutePrice | null} null when no price is known.
 */
function priceFor(provider, model, options) {
  const override = overridesOf(options).get(`${provider}/${model}`)
  if (override !== undefined) return override
  if (isFreeProvider(provider, options)) return { free: true, peakMultiplier: 0 }
  if (provider === 'uncensoredllm') {
    const price = UNCENSORED_LLM_CNY[model]
    return price === undefined ? null : { ...price, cacheWrite: price.input, peakMultiplier: 1 }
  }
  if (provider.startsWith('deepseek')) {
    const price = DEEPSEEK_CNY[model]
    if (price === undefined) return null
    const peakMultiplier = options.peakPricing === false ? 1 : price.peakMultiplier
    return { ...price, cacheWrite: price.input, peakMultiplier }
  }
  if (provider.startsWith('minimax')) {
    const price = MINIMAX_CNY[model]
    return price === undefined ? null : { ...price, cacheWrite: price.input, peakMultiplier: 1 }
  }
  return null
}

/**
 * @param {string} provider Provider route id.
 * @param {{ freeProviders?: readonly string[] }} options Normalized options.
 * @returns {boolean} whether the route runs on the user's own hardware.
 */
function isFreeProvider(provider, options) {
  if (FREE_PROVIDER_NAMES.includes(provider)) return true
  for (const extra of options.freeProviders ?? []) if (extra === provider) return true
  return FREE_PREFIXES.some((prefix) => provider.startsWith(prefix))
}

/**
 * Parse `config.prices` once per mount into a route map.
 * @param {{ prices?: Record<string, unknown>, freeProviders?: readonly string[], peakPricing?: boolean }} options Raw options.
 * @returns {Map<string, RoutePrice | { free: true, peakMultiplier: 0 }>} accepted overrides.
 */
function overridesOf(options) {
  if (options._overrideMap !== undefined) return options._overrideMap
  const map = new Map()
  const raw = options.prices
  if (raw !== null && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (value === null || typeof value !== 'object') continue
      if (value.free === true) {
        map.set(key, { free: true, peakMultiplier: 0 })
        continue
      }
      const input = Number(value.input)
      const output = Number(value.output)
      if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) continue
      const cacheRead = value.cacheRead === undefined ? input : Number(value.cacheRead)
      const cacheWrite = value.cacheWrite === undefined ? input : Number(value.cacheWrite)
      const peakMultiplier = value.peakMultiplier === undefined ? 1 : Number(value.peakMultiplier)
      if (!Number.isFinite(cacheRead) || cacheRead < 0 || !Number.isFinite(cacheWrite) || cacheWrite < 0) continue
      if (!Number.isFinite(peakMultiplier) || peakMultiplier < 1) continue
      map.set(key, { input, cacheRead, cacheWrite, output, peakMultiplier })
    }
  }
  Object.defineProperty(options, '_overrideMap', { value: map, enumerable: false, configurable: true })
  return map
}

/**
 * Whether an instant falls inside DeepSeek's weekday peak windows, in Beijing time.
 * China has no daylight saving time, so UTC+8 arithmetic is exact.
 * @param {number} time Unix epoch milliseconds.
 * @returns {boolean} true inside Monday-Friday 09:00-12:00 or 14:00-18:00.
 */
function isDeepSeekPeak(time) {
  if (!Number.isFinite(time)) return false
  const beijing = new Date(time + 8 * 60 * 60 * 1000)
  const day = beijing.getUTCDay()
  if (day === 0 || day === 6) return false
  const hour = beijing.getUTCHours() + beijing.getUTCMinutes() / 60
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

/**
 * The last `usage` chunk of one durable Assistant stream.
 * @param {unknown} stream AssistantStreamRecord[] from `assistant/attempt`.
 * @returns {Record<string, unknown> | undefined} the provider-reported usage sample.
 */
function lastUsageChunk(stream) {
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record !== null && typeof record === 'object'
      && record.type === 'chunk'
      && record.chunk !== null && typeof record.chunk === 'object'
      && record.chunk.type === 'usage'
      && record.chunk.usage !== null && typeof record.chunk.usage === 'object') {
      return record.chunk.usage
    }
  }
  return undefined
}

/**
 * The usage one durable Assistant settlement contributes, mirroring token-meter.
 * @param {Record<string, any>} event Durable Session event.
 * @returns {Record<string, unknown> | undefined} usage sample, when present.
 */
function usageOf(event) {
  if (event.type === 'assistant/message') {
    return event.data !== null && typeof event.data === 'object' && event.data.usage !== undefined
      ? event.data.usage
      : undefined
  }
  if (event.type === 'assistant/attempt') return lastUsageChunk(event.data?.stream)
  return undefined
}

/**
 * Route reported on one Assistant message, when the source carries one.
 * @param {Record<string, any>} event `assistant/message` event.
 * @returns {{ provider: string, model: string } | null} route, or null.
 */
function routeOfMessage(event) {
  const source = event.data?.message?.source
  if (source !== null && typeof source === 'object' && source.kind === 'model'
    && typeof source.provider === 'string' && source.provider !== ''
    && typeof source.model === 'string' && source.model !== '') {
    return { provider: source.provider, model: source.model }
  }
  return null
}

/**
 * Normalize the raw plugin-row config.
 * @param {unknown} config Raw row config, possibly null.
 * @returns {{ prices?: Record<string, unknown>, freeProviders: readonly string[], peakPricing: boolean }} options.
 */
function normalizeOptions(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const freeProviders = Array.isArray(raw.freeProviders)
    ? raw.freeProviders.filter((value) => typeof value === 'string' && value !== '')
    : []
  return {
    ...raw,
    freeProviders,
    peakPricing: raw.peakPricing !== false,
  }
}

/**
 * Fold a durable Session log into per-route token buckets and estimated CNY cost.
 *
 * The fold mirrors `tokenUsageProjectionDefinition`: only `assistant/message`
 * (its `data.usage`) and `assistant/attempt` (the last embedded usage chunk)
 * contribute; an `llm/retry-started` closes the replacement slot; a later
 * settlement for the same Turn/Step replaces the earlier buckets instead of
 * adding to them. Route attribution uses the message source, or for attempts
 * the latest `model/selection` / `request/header` route.
 * @param {readonly Record<string, any>[]} events Complete raw Session log in seq order.
 * @param {ReturnType<typeof normalizeOptions>} [options] Normalized plugin options.
 * @returns {{ models: object[], totalCost: number, hasUnpriced: boolean, totals: object, currency: string, pricesAsOf: string }} breakdown.
 */
export function estimateSessionCost(events, options = normalizeOptions(undefined)) {
  /** @type {Map<string, any>} */
  const models = new Map()
  /** @param {string} provider @param {string} model */
  const entryOf = (provider, model) => {
    const key = `${provider}\u0000${model}`
    let entry = models.get(key)
    if (entry === undefined) {
      entry = {
        provider,
        model,
        calls: 0,
        peakCalls: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        cost: 0,
        free: false,
        priced: true,
      }
      models.set(key, entry)
    }
    return entry
  }
  /** @type {{ turn: number | undefined, step: number | undefined, provider: string, model: string, buckets: {input: number, cacheRead: number, cacheWrite: number, output: number}, cost: number | null, peak: boolean } | null} */
  let last = null
  /** @type {{ provider: string, model: string } | null} */
  let currentRoute = null
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'model/selection') {
      const data = event.data
      if (data !== null && typeof data === 'object'
        && typeof data.provider === 'string' && data.provider !== ''
        && typeof data.model === 'string' && data.model !== '') {
        currentRoute = { provider: data.provider, model: data.model }
      }
      continue
    }
    if (event.type === 'request/header') {
      const config = event.data?.header?.config
      if (config !== null && typeof config === 'object'
        && typeof config.provider === 'string' && config.provider !== ''
        && typeof config.model === 'string' && config.model !== '') {
        currentRoute = { provider: config.provider, model: config.model }
      }
      continue
    }
    if (event.type === 'llm/retry-started') {
      if (last !== null && last.turn === event.data?.turn && last.step === event.data?.step) last = null
      continue
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
    const usage = usageOf(event)
    if (usage === undefined) continue
    const messageRoute = event.type === 'assistant/message' ? routeOfMessage(event) : null
    // Remember the latest explicitly attributed route so a later usage-bearing
    // `assistant/attempt` (a failed stream that still reported usage) is priced
    // even when its own request wrote no header event.
    if (messageRoute !== null) currentRoute = messageRoute
    const route = messageRoute ?? currentRoute ?? { provider: 'unknown', model: 'unknown' }
    const buckets = {
      input: Number(usage.inputTokens) || 0,
      cacheRead: Number(usage.cacheReadTokens) || 0,
      cacheWrite: Number(usage.cacheWriteTokens) || 0,
      output: Number(usage.outputTokens) || 0,
    }
    const price = priceFor(route.provider, route.model, options)
    const peak = price !== null && price.peakMultiplier > 1 && isDeepSeekPeak(Number(event.time))
    const cost = price === null
      ? null
      : price.free === true
        ? 0
        : ((buckets.input * price.input
          + buckets.cacheRead * price.cacheRead
          + buckets.cacheWrite * price.cacheWrite
          + buckets.output * price.output) / 1e6) * (peak ? price.peakMultiplier : 1)
    const turn = event.data?.turn
    const step = event.data?.step
    const previous = last !== null && last.turn === turn && last.step === step ? last : null
    if (previous !== null) {
      const previousEntry = entryOf(previous.provider, previous.model)
      previousEntry.calls -= 1
      if (previous.peak) previousEntry.peakCalls -= 1
      previousEntry.inputTokens -= previous.buckets.input
      previousEntry.cacheReadTokens -= previous.buckets.cacheRead
      previousEntry.cacheWriteTokens -= previous.buckets.cacheWrite
      previousEntry.outputTokens -= previous.buckets.output
      if (previous.cost !== null && typeof previousEntry.cost === 'number') previousEntry.cost -= previous.cost
    }
    const entry = entryOf(route.provider, route.model)
    entry.calls += 1
    if (peak) entry.peakCalls += 1
    entry.inputTokens += buckets.input
    entry.cacheReadTokens += buckets.cacheRead
    entry.cacheWriteTokens += buckets.cacheWrite
    entry.outputTokens += buckets.output
    if (price === null) {
      entry.priced = false
      entry.cost = null
    } else if (price.free === true) {
      entry.free = true
    } else if (typeof entry.cost === 'number') {
      entry.cost += cost
    }
    last = { turn, step, provider: route.provider, model: route.model, buckets, cost, peak }
  }
  const totals = { calls: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
  let totalCost = 0
  let hasUnpriced = false
  const rows = []
  for (const entry of models.values()) {
    if (entry.calls <= 0) continue
    totals.calls += entry.calls
    totals.inputTokens += entry.inputTokens
    totals.cacheReadTokens += entry.cacheReadTokens
    totals.cacheWriteTokens += entry.cacheWriteTokens
    totals.outputTokens += entry.outputTokens
    if (entry.cost === null) hasUnpriced = true
    else totalCost += entry.cost
    rows.push({
      ...entry,
      cost: entry.cost === null ? null : Math.round(entry.cost * 1e6) / 1e6,
    })
  }
  rows.sort((left, right) => (right.cost ?? -1) - (left.cost ?? -1) || right.outputTokens - left.outputTokens)
  totals.totalTokens = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens + totals.outputTokens
  return {
    models: rows,
    totalCost: Math.round(totalCost * 1e6) / 1e6,
    hasUnpriced,
    totals,
    currency: 'CNY',
    pricesAsOf: PRICES_AS_OF,
  }
}

/**
 * Write one JSON response without throwing on a dead socket.
 * @param {import('node:http').ServerResponse} response HTTP response.
 * @param {number} status HTTP status code.
 * @param {unknown} body JSON-serializable payload.
 */
function sendJson(response, status, body) {
  if (response.writableEnded || response.destroyed) return
  try {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    response.end(JSON.stringify(body))
  } catch {
    response.destroy?.()
  }
}

/** @param {string} sessionId Candidate Session id. @returns {boolean} whether it is safe to look up. */
function isSafeSessionId(sessionId) {
  return typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 256 && !/[\u0000-\u001f\u007f]/.test(sessionId)
}

/**
 * Answer one per-session cost request.
 * @param {any} ctx Host plugin Context.
 * @param {ReturnType<typeof normalizeOptions>} options Normalized options.
 * @param {Map<string, { sig: string, at: number, payload: unknown }>} cache Per-Session answers.
 * @param {import('node:http').IncomingMessage} request HTTP request.
 * @param {import('node:http').ServerResponse} response HTTP response.
 */
async function handleRequest(ctx, options, cache, request, response) {
  if (request.method !== 'GET') {
    sendJson(response, 405, { ok: false, code: 'method-not-allowed', message: 'only GET is accepted' })
    return
  }
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (!isSafeSessionId(sessionId)) {
    sendJson(response, 400, { ok: false, code: 'bad-request', message: 'a valid sessionId is required' })
    return
  }
  const sig = (url.searchParams.get('sig') ?? '').slice(0, 96)
  const cached = cache.get(sessionId)
  if (cached !== undefined && cached.sig === sig && Date.now() - cached.at < CACHE_TTL_MS) {
    sendJson(response, 200, cached.payload)
    return
  }
  const sessionQuery = ctx.get?.('sessionQuery')
  if (sessionQuery === undefined || sessionQuery === null || typeof sessionQuery.readSession !== 'function') {
    sendJson(response, 503, { ok: false, code: 'session-query-unavailable', message: 'the Session query service is unavailable' })
    return
  }
  try {
    const snapshot = await sessionQuery.readSession(sessionId)
    const events = snapshot !== null && typeof snapshot === 'object' && Array.isArray(snapshot.events) ? snapshot.events : null
    if (events === null) throw new Error('the Session query returned no event log')
    const estimate = estimateSessionCost(events, options)
    const payload = { ok: true, sessionId, ...estimate }
    if (cache.size >= CACHE_LIMIT && !cache.has(sessionId)) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(sessionId, { sig, at: Date.now(), payload })
    sendJson(response, 200, payload)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    try {
      if (ctx.logger !== undefined && typeof ctx.logger.warn === 'function') ctx.logger.warn(`token-usage-display: cost read failed: ${message}`)
    } catch { /* logging must not fail the response */ }
    sendJson(response, 500, { ok: false, code: 'cost-unavailable', message: 'the Session cost could not be computed' })
  }
}

/** Services the Host half needs before it can register the route. */
export const inject = ['webServer']

/** Plugin name used by loader diagnostics. */
export const name = 'token-usage-display'

/**
 * Register the Session cost route for as long as this plugin stays mounted.
 * @param {any} ctx Host plugin Context.
 * @param {unknown} [config] Raw loader-row config (`prices`, `freeProviders`, `peakPricing`).
 */
export function apply(ctx, config) {
  const options = normalizeOptions(config)
  const cache = new Map()
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: ROUTE_PATH,
      handler: (request, response) => { void handleRequest(ctx, options, cache, request, response) },
    }),
    'token-usage-display: cost route',
  )
}
