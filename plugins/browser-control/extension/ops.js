/**
 * Page-side operations for the DSH browser-control extension.
 *
 * `OPS` is the exact map the Host may invoke through `frame.exec`. Chrome
 * serializes each `func` with `Function.prototype.toString()` and evaluates it
 * inside the tab's isolated world, so every function below must be completely
 * self-contained: no imports, no module-scope helpers, no closures. Only page
 * globals (`document`, `window`, `chrome`) and the single argument object are
 * available at run time.
 *
 * Shared conventions:
 * - the ref attribute is `data-dsh-bc-ref`;
 * - refs are per-frame (`e1`, `e2`, ...), the Host prefixes them for other frames;
 * - every function accepts one plain object and returns JSON-serializable data;
 * - the overlay UI is never part of a snapshot.
 */

/**
 * Build a compact, bounded page snapshot: interactive elements with refs,
 * headings for context, and an optional text excerpt.
 * @param {{ maxElements?: number, textChars?: number }} options bounds.
 * @returns {object} snapshot payload.
 */
function snapshot(options) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  const ATTR = 'data-dsh-bc-ref'
  const OVERLAY_HOST_ID = 'dsh-bc-overlay-host'
  const doc = document

  // maxElements defaults to 200 when absent; an explicit 0 means "do not label
  // interactive elements" (the Host uses that for text-only snapshots).
  let maxElements = 200
  if (typeof opts.maxElements === 'number' && Number.isFinite(opts.maxElements) && opts.maxElements >= 0) {
    maxElements = Math.floor(opts.maxElements)
  }
  let textChars = 0
  if (typeof opts.textChars === 'number' && Number.isFinite(opts.textChars) && opts.textChars > 0) {
    textChars = Math.floor(opts.textChars)
  }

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
    // The overlay lives in its own shadow root, but guard the host anyway so
    // the control UI can never be mistaken for page content.
    if (el.closest('#' + OVERLAY_HOST_ID) !== null) continue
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
    const heading = collapse(node.innerText || node.textContent)
    if (heading === '') continue
    headings.push(node.tagName.toLowerCase() + ': ' + (heading.length > 120 ? heading.slice(0, 120) + '…' : heading))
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
 * Resolve a snapshot ref or CSS selector to viewport-center coordinates.
 * @param {{ ref?: string, selector?: string }} arg target description.
 * @returns {object} coordinates and element facts, or `{ missing: true }`.
 */
function locate(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  let el = null
  if (typeof input.ref === 'string' && input.ref !== '') {
    const ref = input.ref.replace(/[^0-9a-zA-Z_-]/g, '')
    if (ref !== '') el = document.querySelector('[data-dsh-bc-ref="' + ref + '"]')
  }
  if (el === null && typeof input.selector === 'string' && input.selector !== '') {
    try {
      el = document.querySelector(input.selector)
    } catch (error) {
      return { error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
  }
  if (el === null) return { missing: true }
  try {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  } catch (error) {}

  const rect = el.getBoundingClientRect()
  let style = null
  try {
    style = window.getComputedStyle(el)
  } catch (error) {}
  const rawName = String(
    el.getAttribute('aria-label')
    || el.getAttribute('placeholder')
    || el.getAttribute('title')
    || el.innerText
    || el.textContent
    || el.value
    || '',
  ).replace(/\s+/g, ' ').trim()
  const x = Math.round((rect.left + rect.width / 2) * 100) / 100
  const y = Math.round((rect.top + rect.height / 2) * 100) / 100
  return {
    x: x,
    y: y,
    width: Math.round(rect.width * 100) / 100,
    height: Math.round(rect.height * 100) / 100,
    tag: el.tagName === undefined ? '' : el.tagName.toLowerCase(),
    type: (el.getAttribute('type') || '').toLowerCase(),
    name: rawName.length > 100 ? rawName.slice(0, 100) + '…' : rawName,
    disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
    visible: style !== null && style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0,
    inViewport: x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight,
  }
}

/**
 * Click an element with a browser-like event sequence.
 * @param {{ ref?: string, selector?: string }} arg target description.
 * @returns {{ clicked: true, tag: string, name: string } | { missing: true } | { error: string }}.
 */
function click(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  let el = null
  if (typeof input.ref === 'string' && input.ref !== '') {
    const ref = input.ref.replace(/[^0-9a-zA-Z_-]/g, '')
    if (ref !== '') el = document.querySelector('[data-dsh-bc-ref="' + ref + '"]')
  }
  if (el === null && typeof input.selector === 'string' && input.selector !== '') {
    try {
      el = document.querySelector(input.selector)
    } catch (error) {
      return { error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
  }
  if (el === null) return { missing: true }

  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  if (tag === 'select') return { error: 'use type with the option label' }

  const name = String(
    el.getAttribute('aria-label')
    || el.getAttribute('placeholder')
    || el.getAttribute('title')
    || el.innerText
    || el.textContent
    || el.value
    || '',
  ).replace(/\s+/g, ' ').trim()

  try {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  } catch (error) {}
  try {
    if (typeof el.focus === 'function') el.focus({ preventScroll: true })
  } catch (error) {}

  function fire(type, pointer, buttons) {
    const init = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: buttons,
      clientX: Math.round(el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2),
      clientY: Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2),
    }
    let event = null
    try {
      if (pointer && typeof window.PointerEvent === 'function') event = new window.PointerEvent(type, init)
      else event = new window.MouseEvent(type, init)
    } catch (error) {
      event = null
    }
    if (event !== null) {
      try {
        el.dispatchEvent(event)
      } catch (error) {}
    }
  }

  if (typeof el.click === 'function') {
    fire('mousedown', false, 1)
    fire('mouseup', false, 0)
    try {
      el.click()
    } catch (error) {
      return { error: 'click failed: ' + (error && error.message ? error.message : 'unknown error') }
    }
  } else {
    fire('pointerdown', true, 1)
    fire('mousedown', false, 1)
    fire('pointerup', true, 0)
    fire('mouseup', false, 0)
    fire('click', false, 0)
  }

  return {
    clicked: true,
    tag: tag,
    name: name.length > 100 ? name.slice(0, 100) + '…' : name,
  }
}

/**
 * Focus a target and prepare it for text entry: pick a select option, toggle a
 * checkbox/radio, or focus a text field and optionally clear it.
 * @param {{ ref?: string, selector?: string, text?: string, clear?: boolean }} arg.
 * @returns {object} preparation outcome.
 */
function prepareType(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  let el = null
  if (typeof input.ref === 'string' && input.ref !== '') {
    const ref = input.ref.replace(/[^0-9a-zA-Z_-]/g, '')
    if (ref !== '') el = document.querySelector('[data-dsh-bc-ref="' + ref + '"]')
  }
  if (el === null && typeof input.selector === 'string' && input.selector !== '') {
    try {
      el = document.querySelector(input.selector)
    } catch (error) {
      return { error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
  }
  if (el === null) return { missing: true }

  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  const wanted = String(input.text === null || input.text === undefined ? '' : input.text).trim()
  const focused = function () { return document.activeElement === el }

  if (tag === 'select') {
    let option = null
    for (let index = 0; index < el.options.length; index += 1) {
      const candidate = el.options[index]
      if (candidate.value === wanted || String(candidate.textContent).trim() === wanted) {
        option = candidate
        break
      }
    }
    if (option === null) {
      const lower = wanted.toLowerCase()
      for (let index = 0; index < el.options.length; index += 1) {
        const candidate = el.options[index]
        const label = String(candidate.textContent).trim()
        if (wanted !== '' && (label.toLowerCase().includes(lower) || String(candidate.value).toLowerCase() === lower)) {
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
      tag: 'select',
      type: '',
      focused: focused(),
      contenteditable: false,
      value: el.value,
      text: String(option.textContent).trim(),
    }
  }

  if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
    const shouldCheck = !/^(false|0|no|off|uncheck)$/i.test(wanted)
    if ((el.checked === true) !== shouldCheck) el.click()
    return {
      ok: true,
      kind: 'toggle',
      tag: 'input',
      type: el.type,
      focused: focused(),
      contenteditable: false,
      checked: el.checked === true,
    }
  }

  try {
    el.scrollIntoView({ block: 'center', inline: 'center' })
  } catch (error) {}
  if (typeof el.focus === 'function') {
    try {
      el.focus({ preventScroll: true })
    } catch (error) {
      try {
        el.focus()
      } catch (error2) {}
    }
  }
  if (input.clear === true) {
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
      } else if (tag === 'input' || tag === 'textarea') {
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
    focused: focused(),
    contenteditable: el.isContentEditable === true,
    readOnly: el.readOnly === true,
    disabled: el.disabled === true,
  }
}

/**
 * Append text to the currently focused editable element.
 * @param {{ text?: string }} arg text to insert.
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}.
 */
function insertText(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  const text = String(input.text === null || input.text === undefined ? '' : input.text)
  const el = document.activeElement
  if (el === null || el === document.body || el === document.documentElement) {
    return { ok: false, error: 'no focused editable element' }
  }
  const tag = el.tagName === undefined ? '' : el.tagName.toLowerCase()
  let value = ''

  if (el.isContentEditable === true) {
    try {
      document.execCommand('insertText', false, text)
    } catch (error) {
      return { ok: false, error: 'insertText failed: ' + (error && error.message ? error.message : 'unknown error') }
    }
    value = String(el.innerText || el.textContent || '')
  } else if (tag === 'select') {
    return { ok: false, error: 'use prepareType to select an option' }
  } else if (tag === 'input' || tag === 'textarea') {
    const next = String(el.value === null || el.value === undefined ? '' : el.value) + text
    try {
      const prototype = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
      const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value')
      if (descriptor !== undefined && typeof descriptor.set === 'function') descriptor.set.call(el, next)
      else el.value = next
    } catch (error) {
      el.value = next
    }
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } catch (error) {}
    value = String(el.value === null || el.value === undefined ? '' : el.value)
  } else if (typeof el.value === 'string') {
    value = el.value + text
    el.value = value
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } catch (error) {}
  } else {
    return { ok: false, error: 'focused element is not editable' }
  }

  return {
    ok: true,
    value: value.length > 400 ? value.slice(0, 400) + '…' : value,
  }
}

/**
 * Scroll the document by direction.
 * @param {{ direction?: string, amount?: number }} arg scroll request.
 * @returns {{ y: number }} resulting scroll offset.
 */
function scroll(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  const direction = typeof input.direction === 'string' ? input.direction.toLowerCase() : 'down'
  const rawAmount = Number(input.amount)
  const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : 600
  const doc = document
  if (direction === 'top') {
    window.scrollTo(0, 0)
  } else if (direction === 'bottom') {
    window.scrollTo(0, doc.documentElement === null ? 0 : doc.documentElement.scrollHeight)
  } else if (direction === 'up') {
    window.scrollBy(0, -amount)
  } else {
    window.scrollBy(0, amount)
  }
  return { y: Math.round(window.scrollY) }
}

/**
 * Probe for visible text and/or a selector.
 * @param {{ text?: string, selector?: string }} arg probe request.
 * @returns {{ found: boolean } | { found: false, error: string }}.
 */
function probe(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  let found = false
  const hasText = typeof input.text === 'string' && input.text !== ''
  const hasSelector = typeof input.selector === 'string' && input.selector !== ''

  if (hasText) {
    const body = document.body
    const haystack = body !== null
      ? String(body.innerText || '')
      : String(document.documentElement !== null ? document.documentElement.innerText || '' : '')
    found = haystack.toLowerCase().includes(String(input.text).toLowerCase())
  }

  if (hasSelector) {
    let match = null
    try {
      match = document.querySelector(input.selector)
    } catch (error) {
      return { found: false, error: 'invalid selector: ' + (error && error.message ? error.message : 'parse failed') }
    }
    const selectorFound = match !== null
    found = hasText ? found && selectorFound : selectorFound
  }

  return { found: found }
}

/**
 * Show, update, or remove the "being controlled" overlay pill.
 * @param {{ show?: boolean, label?: string }} arg overlay request.
 * @returns {{ shown: boolean }}.
 */
function overlay(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  const HOST_ID = 'dsh-bc-overlay-host'
  const DEFAULT_LABEL = 'DSH 正在控制此页面'
  const show = input.show !== false
  const existing = document.getElementById(HOST_ID)

  if (show !== true) {
    if (existing !== null && typeof existing.remove === 'function') existing.remove()
    return { shown: false }
  }

  const rawLabel = typeof input.label === 'string' ? input.label.trim() : ''
  const label = rawLabel === '' ? DEFAULT_LABEL : rawLabel

  let host = existing
  let root = null
  if (host !== null) {
    try {
      root = host.shadowRoot
    } catch (error) {
      root = null
    }
    if (root === null) {
      try {
        host.remove()
      } catch (error) {}
      host = null
    }
  }

  if (host === null) {
    host = document.createElement('div')
    host.id = HOST_ID
    host.style.position = 'fixed'
    host.style.left = '0'
    host.style.top = '0'
    host.style.width = '0'
    host.style.height = '0'
    host.style.pointerEvents = 'none'
    host.style.zIndex = '2147483647'
    root = host.attachShadow({ mode: 'open' })

    // Style through CSSOM rather than a <style> element so strict page CSP
    // (style-src without 'unsafe-inline') cannot strip the control UI.
    function applyStyles(element, styles) {
      for (const key in styles) {
        if (!Object.prototype.hasOwnProperty.call(styles, key)) continue
        try {
          element.style[key] = styles[key]
        } catch (error) {}
      }
    }

    const pill = document.createElement('div')
    applyStyles(pill, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '2147483647',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      boxSizing: 'border-box',
      direction: 'ltr',
      textAlign: 'left',
      visibility: 'visible',
      opacity: '1',
      letterSpacing: 'normal',
      textTransform: 'none',
      whiteSpace: 'nowrap',
      background: '#2563EB',
      color: '#FFFFFF',
      fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif',
      fontSize: '13px',
      fontWeight: '500',
      lineHeight: '1.4',
      padding: '8px 8px 8px 12px',
      borderRadius: '999px',
      boxShadow: '0 6px 20px rgba(15,23,42,.28)',
      pointerEvents: 'auto',
      userSelect: 'none',
    })
    const text = document.createElement('span')
    text.setAttribute('data-dsh-label', '')
    text.textContent = label
    applyStyles(text, { pointerEvents: 'none', color: '#FFFFFF' })
    const stop = document.createElement('button')
    stop.type = 'button'
    stop.textContent = '停止'
    applyStyles(stop, {
      appearance: 'none',
      border: '0',
      borderRadius: '999px',
      margin: '0',
      padding: '3px 10px',
      background: 'rgba(255,255,255,0.18)',
      color: '#FFFFFF',
      fontFamily: 'inherit',
      fontSize: '13px',
      fontWeight: '600',
      lineHeight: '1.4',
      cursor: 'pointer',
      pointerEvents: 'auto',
    })
    stop.addEventListener('mouseenter', function () {
      stop.style.background = 'rgba(255,255,255,0.32)'
    })
    stop.addEventListener('mouseleave', function () {
      stop.style.background = 'rgba(255,255,255,0.18)'
    })
    stop.addEventListener('click', function (event) {
      if (event !== null && typeof event.preventDefault === 'function') {
        event.preventDefault()
        event.stopPropagation()
      }
      try {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
          chrome.runtime.sendMessage({ type: 'dsh-takeover-stop' })
        }
      } catch (error) {}
    })
    pill.appendChild(text)
    pill.appendChild(stop)
    root.appendChild(pill)

    const parent = document.documentElement !== null ? document.documentElement : document.body
    if (parent === null) return { shown: false }
    parent.appendChild(host)
  } else {
    const labelNode = root.querySelector('[data-dsh-label]')
    if (labelNode !== null) labelNode.textContent = label
  }

  return { shown: true }
}

/**
 * Press one key on the focused element inside this frame.
 *
 * Synthetic keyboard events do not trigger browser defaults such as implicit
 * form submission, so `type` with `submit` in a frame should click the submit
 * control when a page ignores Enter.
 * @param {{ key?: string }} arg key request.
 * @returns {{ ok: boolean, key?: string, error?: string }} outcome.
 */
function pressKey(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  const key = typeof input.key === 'string' ? input.key : ''
  if (key === '') return { ok: false, error: 'pressKey requires key' }
  const known = {
    Enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
    Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
    Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
    Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
    Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
    Space: { key: ' ', code: 'Space', keyCode: 32 },
  }
  const description = known[key] !== undefined
    ? known[key]
    : { key: key, code: key, keyCode: 0 }
  const target = document.activeElement !== null ? document.activeElement : document
  const dispatch = function (type) {
    try {
      const event = new KeyboardEvent(type, {
        key: description.key,
        code: description.code,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
      })
      try {
        Object.defineProperty(event, 'keyCode', { get: function () { return description.keyCode } })
        Object.defineProperty(event, 'which', { get: function () { return description.keyCode } })
      } catch (error) {}
      target.dispatchEvent(event)
    } catch (error) {}
  }
  dispatch('keydown')
  dispatch('keypress')
  dispatch('keyup')
  return { ok: true, key: key }
}

/**
 * Evaluate one JavaScript expression inside this frame.
 *
 * Runs in the extension's isolated world, so it never sees page globals and a
 * strict extension CSP may refuse `eval`; such a refusal is reported instead of
 * throwing so the Host can fall back to `snapshot`.
 * @param {{ expression?: string }} arg expression request.
 * @returns {{ ok: boolean, value?: any, error?: string }} result.
 */
function evaluate(arg) {
  const input = arg !== null && typeof arg === 'object' ? arg : {}
  const expression = String(input.expression === null || input.expression === undefined ? '' : input.expression)
  if (expression === '') return { ok: false, error: 'evaluate requires expression' }
  try {
    const value = (0, eval)(expression)
    let serialized
    try {
      serialized = JSON.parse(JSON.stringify(value === undefined ? null : value))
    } catch (error) {
      serialized = String(value)
    }
    return { ok: true, value: serialized }
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) }
  }
}

/** Page-level metadata for status and navigation results.
 * @returns {object} url, title, readyState, visibility, viewport, scroll.
 */
function meta() {
  const doc = document
  return {
    url: location.href,
    title: document.title,
    readyState: doc.readyState,
    visibility: doc.visibilityState,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: {
      y: Math.round(window.scrollY),
      height: doc.documentElement === null ? 0 : doc.documentElement.scrollHeight,
    },
  }
}

/** Injected operation table. Keys are the `op` values accepted by `frame.exec`. */
export const OPS = {
  snapshot: snapshot,
  locate: locate,
  click: click,
  prepareType: prepareType,
  insertText: insertText,
  pressKey: pressKey,
  evaluate: evaluate,
  scroll: scroll,
  probe: probe,
  overlay: overlay,
  meta: meta,
}
