/**
 * Functions injected into the controlled page.
 *
 * Every function is self-contained (no imports, no closures) because it is
 * serialized with `Function.prototype.toString()` and evaluated inside the tab
 * through `Runtime.evaluate`. The walker assigns stable-per-snapshot
 * `data-dsh-bc-ref` attributes so later `click`/`type` calls can address an
 * element an LLM saw as `e12`.
 */

/**
 * Serialize one page function plus its argument into an evaluable expression.
 * @param {(...args: any[]) => any} fn self-contained page function.
 * @param {Record<string, unknown>} [arg] JSON argument.
 * @returns {string} expression for `Runtime.evaluate`.
 */
function callInPage(fn, arg = {}) {
  return `(${fn.toString()})(${JSON.stringify(arg)})`
}

/**
 * Build a compact, bounded page snapshot: interactive elements with refs,
 * headings for context, and an optional text excerpt.
 * @param {{ maxElements?: number, textChars?: number }} options bounds.
 * @returns {object} snapshot payload.
 */
function snapshotPage(options) {
  const opts = options || {}
  const ATTR = 'data-dsh-bc-ref'
  const doc = document
  const maxElements = typeof opts.maxElements === 'number' && opts.maxElements > 0 ? Math.floor(opts.maxElements) : 200
  const textChars = typeof opts.textChars === 'number' && opts.textChars > 0 ? Math.floor(opts.textChars) : 0

  const stale = doc.querySelectorAll('[' + ATTR + ']')
  for (let index = 0; index < stale.length; index += 1) stale[index].removeAttribute(ATTR)

  const vw = window.innerWidth
  const vh = window.innerHeight

  function collapse(value) {
    return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim()
  }

  function rendered(el) {
    if (el === null || !el.isConnected) return false
    if (typeof el.getBoundingClientRect !== 'function') return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    let style = null
    try {
      style = window.getComputedStyle(el)
    } catch (error) {
      return false
    }
    if (style === null) return false
    if (style.visibility === 'hidden' || style.display === 'none') return false
    if (style.opacity !== '' && Number(style.opacity) === 0) return false
    return true
  }

  function labelOf(el) {
    const aria = el.getAttribute('aria-label')
    if (aria !== null && collapse(aria) !== '') return collapse(aria)
    const labelledBy = el.getAttribute('aria-labelledby')
    if (labelledBy !== null && labelledBy !== '') {
      const parts = labelledBy.split(/\s+/).map(function (id) {
        const node = doc.getElementById(id)
        return node === null ? '' : collapse(node.innerText || node.textContent)
      }).filter(function (part) { return part !== '' })
      if (parts.length > 0) return parts.join(' ')
    }
    if (el.labels !== undefined && el.labels !== null && el.labels.length > 0) {
      const labels = Array.prototype.map.call(el.labels, function (label) {
        return collapse(label.innerText || label.textContent)
      }).filter(function (part) { return part !== '' })
      if (labels.length > 0) return labels.join(' ')
    }
    const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'submit' || type === 'button' || type === 'reset') {
        const value = collapse(el.value)
        if (value !== '') return value
      }
      if (type === 'image') {
        const alt = collapse(el.getAttribute('alt'))
        if (alt !== '') return alt
      }
    }
    const attributes = ['placeholder', 'alt', 'title', 'name']
    for (let index = 0; index < attributes.length; index += 1) {
      const value = el.getAttribute(attributes[index])
      if (value !== null && collapse(value) !== '') return collapse(value)
    }
    // Form controls take their name from a label, never from their own text:
    // a <select>'s textContent is its option list, not an accessible name.
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return ''
    const text = collapse(el.innerText || el.textContent)
    if (text !== '') return text.length > 100 ? text.slice(0, 100) + '…' : text
    const image = el.querySelector === undefined ? null : el.querySelector('img[alt]')
    if (image !== null) {
      const alt = collapse(image.getAttribute('alt'))
      if (alt !== '') return alt
    }
    return ''
  }

  function roleOf(el) {
    const explicit = el.getAttribute('role')
    if (explicit !== null && explicit !== '') return explicit
    const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic'
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'summary') return 'disclosure'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return 'button'
      if (type === 'search') return 'searchbox'
      if (type === 'number') return 'spinbutton'
      if (type === 'range') return 'slider'
      if (type === 'file') return 'file'
      return 'textbox'
    }
    if (el.isContentEditable) return 'textbox'
    if (el.getAttribute('onclick') !== null) return 'clickable'
    return 'generic'
  }

  function quote(value) {
    return '"' + String(value).replace(/"/g, '\\"') + '"'
  }

  function lineOf(el, ref) {
    const rect = el.getBoundingClientRect()
    const inView = rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw
    const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
    let line = '- ' + ref + ' ' + roleOf(el)
    const label = labelOf(el)
    if (label !== '') line += ' ' + quote(label.length > 120 ? label.slice(0, 120) + '…' : label)
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (tag === 'input' || tag === 'textarea') {
      if (type === 'checkbox' || type === 'radio') {
        if (el.checked === true) line += ' (checked)'
      } else if (type === 'password') {
        line += el.value ? ' = "••••"' : ' = ""'
      } else if (el.value !== null && el.value !== undefined && String(el.value) !== '') {
        const value = String(el.value)
        line += ' = ' + quote(value.length > 60 ? value.slice(0, 60) + '…' : value)
      }
      if (el.disabled === true) line += ' (disabled)'
      else if (el.readOnly === true) line += ' (readonly)'
    } else if (tag === 'select') {
      const current = el.selectedIndex >= 0 && el.options[el.selectedIndex] !== undefined
        ? collapse(el.options[el.selectedIndex].text)
        : ''
      const choices = []
      for (let index = 0; index < el.options.length && index < 8; index += 1) {
        if (el.options[index] !== undefined) choices.push(collapse(el.options[index].text).slice(0, 40))
      }
      line += ' = ' + quote(current) + ' options=[' + choices.join(' | ') + (el.options.length > 8 ? ' | …' : '') + ']'
    } else if (tag === 'a' && el.getAttribute('href') !== null) {
      const href = el.getAttribute('href')
      if (href !== '' && !href.startsWith('javascript:')) {
        line += ' -> ' + (href.length > 80 ? href.slice(0, 80) + '…' : href)
      }
    }
    if (el.getAttribute('aria-expanded') !== null) line += ' expanded=' + el.getAttribute('aria-expanded')
    if (el.disabled === true && tag !== 'input' && tag !== 'textarea') line += ' (disabled)'
    if (!inView) line += ' (offscreen)'
    return line
  }

  const SELECTOR = [
    'a[href]',
    'area[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
    '[role="switch"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="slider"]',
    '[contenteditable=""]',
    '[contenteditable="true"]',
    '[onclick]',
    '[tabindex]',
  ].join(',')

  let candidates = []
  try {
    candidates = Array.prototype.slice.call(doc.querySelectorAll(SELECTOR))
  } catch (error) {
    candidates = []
  }

  const elements = []
  let visibleMatched = 0
  for (let index = 0; index < candidates.length; index += 1) {
    const el = candidates[index]
    if (!rendered(el)) continue
    if (el.closest === undefined || el.closest('[aria-hidden="true"]') !== null) continue
    visibleMatched += 1
    if (elements.length >= maxElements) continue
    const ref = 'e' + (elements.length + 1)
    el.setAttribute(ATTR, ref)
    elements.push(lineOf(el, ref))
  }

  const headings = []
  const headingNodes = doc.querySelectorAll('h1,h2,h3')
  for (let index = 0; index < headingNodes.length && headings.length < 20; index += 1) {
    const node = headingNodes[index]
    if (!rendered(node)) continue
    const text = collapse(node.innerText || node.textContent)
    if (text === '') continue
    headings.push(node.tagName.toLowerCase() + ': ' + (text.length > 120 ? text.slice(0, 120) + '…' : text))
  }

  let text = ''
  if (textChars > 0 && doc.body !== null) {
    text = String(doc.body.innerText || '').replace(/\n{3,}/g, '\n\n').trim()
    if (text.length > textChars) text = text.slice(0, textChars) + '\n…(truncated)'
  }

  return {
    url: location.href,
    title: document.title,
    readyState: doc.readyState,
    viewport: { width: vw, height: vh },
    scroll: {
      y: Math.round(window.scrollY),
      height: doc.documentElement === null ? 0 : doc.documentElement.scrollHeight,
    },
    frames: doc.querySelectorAll('iframe').length,
    matched: visibleMatched,
    shown: elements.length,
    truncated: visibleMatched > elements.length,
    elements: elements,
    headings: headings,
    text: text,
  }
}

/**
 * Resolve a snapshot ref or CSS selector to viewport coordinates.
 * @param {{ ref?: string, selector?: string }} arg target description.
 * @returns {object} coordinates and element facts.
 */
function locateElement(arg) {
  const describe = function (el) {
    const rect = el.getBoundingClientRect()
    const style = window.getComputedStyle(el)
    const name = String(
      el.getAttribute('aria-label')
      || el.getAttribute('placeholder')
      || el.getAttribute('title')
      || el.innerText
      || el.textContent
      || el.value
      || '',
    ).replace(/\s+/g, ' ').trim()
    return {
      x: Math.round((rect.left + rect.width / 2) * 100) / 100,
      y: Math.round((rect.top + rect.height / 2) * 100) / 100,
      width: Math.round(rect.width * 100) / 100,
      height: Math.round(rect.height * 100) / 100,
      tag: el.tagName === undefined ? '' : el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || '').toLowerCase(),
      name: name.length > 100 ? name.slice(0, 100) + '…' : name,
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      visible: style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0,
    }
  }

  let el = null
  if (typeof arg.ref === 'string' && arg.ref !== '') {
    const ref = arg.ref.replace(/[^0-9a-zA-Z_-]/g, '')
    el = document.querySelector('[data-dsh-bc-ref="' + ref + '"]')
  }
  if (el === null && typeof arg.selector === 'string' && arg.selector !== '') {
    try {
      el = document.querySelector(arg.selector)
    } catch (error) {
      return { error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
  }
  if (el === null) return { missing: true }
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  }
  const result = describe(el)
  result.inViewport = result.x >= 0 && result.y >= 0 && result.x <= window.innerWidth && result.y <= window.innerHeight
  return result
}

/**
 * Focus a target and prepare it for text entry (clear value, pick a select
 * option, toggle a checkbox). Actual characters are inserted through CDP
 * `Input.insertText`; this only prepares state.
 * @param {{ ref?: string, selector?: string, text: string, clear: boolean }} arg typing request.
 * @returns {object} preparation outcome.
 */
function prepareTyping(arg) {
  let el = null
  if (typeof arg.ref === 'string' && arg.ref !== '') {
    const ref = arg.ref.replace(/[^0-9a-zA-Z_-]/g, '')
    el = document.querySelector('[data-dsh-bc-ref="' + ref + '"]')
  }
  if (el === null && typeof arg.selector === 'string' && arg.selector !== '') {
    try {
      el = document.querySelector(arg.selector)
    } catch (error) {
      return { error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
  }
  if (el === null) return { missing: true }

  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  if (tag === 'select') {
    const wanted = String(arg.text === null || arg.text === undefined ? '' : arg.text).trim()
    let option = null
    for (let index = 0; index < el.options.length; index += 1) {
      const candidate = el.options[index]
      if (candidate.value === wanted || String(candidate.textContent).trim() === wanted) {
        option = candidate
        break
      }
    }
    if (option === null) {
      for (let index = 0; index < el.options.length; index += 1) {
        const candidate = el.options[index]
        const label = String(candidate.textContent).trim()
        if (wanted !== '' && (label.toLowerCase().includes(wanted.toLowerCase()) || String(candidate.value).toLowerCase() === wanted.toLowerCase())) {
          option = candidate
          break
        }
      }
    }
    if (option === null) {
      const choices = Array.prototype.map.call(el.options, function (entry) {
        return String(entry.textContent).trim()
      }).slice(0, 20)
      return { error: 'select has no option matching "' + wanted + '"', options: choices }
    }
    el.value = option.value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return {
      ok: true,
      kind: 'select',
      value: el.value,
      text: String(option.textContent).trim(),
      tag: 'select',
    }
  }

  if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
    const shouldCheck = !/^(false|0|no|off|uncheck)$/i.test(String(arg.text === null || arg.text === undefined ? '' : arg.text).trim())
    if ((el.checked === true) !== shouldCheck) el.click()
    return { ok: true, kind: 'toggle', tag: 'input', type: el.type, checked: el.checked }
  }

  el.scrollIntoView({ block: 'center', inline: 'center' })
  if (typeof el.focus === 'function') el.focus({ preventScroll: true })
  if (arg.clear === true) {
    try {
      if (el.isContentEditable === true) {
        const range = document.createRange()
        range.selectNodeContents(el)
        const selection = window.getSelection()
        if (selection !== null) {
          selection.removeAllRanges()
          selection.addRange(range)
          document.execCommand('delete', false)
        }
      } else {
        const prototype = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value')
        if (descriptor !== undefined && typeof descriptor.set === 'function') descriptor.set.call(el, '')
        else el.value = ''
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
    } catch (error) {}
  }
  return {
    ok: true,
    kind: 'text',
    tag: tag,
    type: (el.getAttribute('type') || '').toLowerCase(),
    focused: document.activeElement === el,
    contenteditable: el.isContentEditable === true,
    readOnly: el.readOnly === true,
    disabled: el.disabled === true,
  }
}

/**
 * Read back the focused element's value after typing.
 * @returns {{ value: string, tag: string }} current value.
 */
function readBackValue() {
  const el = document.activeElement
  if (el === null) return { value: '', tag: '' }
  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  let value = ''
  if (el.isContentEditable === true) value = String(el.innerText || el.textContent || '')
  else if (el.value !== undefined && el.value !== null) value = String(el.value)
  return { value: value.length > 400 ? value.slice(0, 400) + '…' : value, tag: tag }
}

/**
 * Page-level metadata for status and navigation results.
 * @returns {object} url, title, viewport, scroll.
 */
function pageMeta() {
  const doc = document
  return {
    url: location.href,
    title: document.title,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: {
      y: Math.round(window.scrollY),
      height: doc.documentElement === null ? 0 : doc.documentElement.scrollHeight,
    },
    readyState: doc.readyState,
  }
}

/**
 * Whether the visible text currently contains one substring (case-insensitive).
 * @param {{ text: string }} arg needle.
 * @returns {{ found: boolean }} match state.
 */
function pageHasText(arg) {
  const haystack = document.body === null ? String(document.documentElement ? document.documentElement.innerText : '') : String(document.body.innerText || '')
  const needle = String(arg.text === null || arg.text === undefined ? '' : arg.text)
  return { found: haystack.toLowerCase().includes(needle.toLowerCase()) }
}

/**
 * Whether a selector currently matches anything.
 * @param {{ selector: string }} arg selector.
 * @returns {{ found: boolean }} match state.
 */
function pageHasSelector(arg) {
  try {
    return { found: document.querySelector(arg.selector) !== null }
  } catch (error) {
    return { found: false, error: error && error.message ? error.message : 'invalid selector' }
  }
}

/**
 * Scroll the document to one edge.
 * @param {{ edge: 'top' | 'bottom' }} arg target edge.
 * @returns {{ y: number }} resulting scroll offset.
 */
function scrollToEdge(arg) {
  const height = document.documentElement === null ? 0 : document.documentElement.scrollHeight
  if (arg.edge === 'bottom') window.scrollTo(0, height)
  else window.scrollTo(0, 0)
  return { y: Math.round(window.scrollY) }
}

export const pageScripts = {
  snapshotPage,
  locateElement,
  prepareTyping,
  readBackValue,
  pageMeta,
  pageHasText,
  pageHasSelector,
  scrollToEdge,
}

export { callInPage }
