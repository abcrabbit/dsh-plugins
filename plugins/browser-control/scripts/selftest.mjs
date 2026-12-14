/**
 * Standalone acceptance test for the browser-control library.
 *
 * Runs without DSH: launches a real Chromium, then exercises navigation,
 * snapshot refs, mouse click, typing, select handling, tabs, screenshots, and
 * JavaScript evaluation. Usage:
 *
 *   node scripts/selftest.mjs [--visible]
 */
import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserSession, resolveSettings } from '../lib/browser.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageDir = join(here, '..')
const visible = process.argv.includes('--visible')

const settings = resolveSettings({
  port: 9333,
  profileDir: join(packageDir, '.selftest-profile'),
  headless: !visible,
  launchTimeoutMs: 30000,
  settleMs: 300,
}, join(packageDir, '.selftest-profile'))

const session = new BrowserSession(settings, {
  workspaceDirectory: () => join(packageDir, '.selftest-output'),
})

let passed = 0
let failed = 0

/**
 * Assert one condition.
 * @param {string} label check name.
 * @param {boolean} condition outcome.
 * @param {unknown} [detail] extra detail on failure.
 */
function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`)
  }
}

/**
 * Find the ref of the first element line whose text includes a marker.
 * @param {string[]} lines snapshot element lines.
 * @param {string} marker substring to find.
 * @returns {string | undefined} ref like `e3`.
 */
function refOf(lines, marker) {
  const line = lines.find((entry) => entry.includes(marker))
  return line === undefined ? undefined : line.slice(2).split(' ')[0]
}

const fixtureHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Browser Control Test</title></head>
<body>
  <h1>Browser Control Test</h1>
  <p>Static paragraph for text extraction.</p>
  <button id="b1" onclick="document.getElementById('out').textContent='clicked'">Click me</button>
  <div id="out">idle</div>
  <label for="q">Search field</label>
  <input id="q" placeholder="Search here" />
  <select id="sel"><option value="a">Alpha</option><option value="b">Beta</option></select>
  <a id="lnk" href="#frag">A link</a>
  <div style="height:2400px">tall page</div>
</body></html>`

const fixtureUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(fixtureHtml)

try {
  console.log('== status before launch ==')
  const leftover = await session.status()
  if (leftover.running === true) {
    console.log('  closing a browser left over on the test port first')
    await session.closeBrowser()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  const initial = await session.status()
  check('endpoint not running initially', initial.running === false, initial)

  console.log('== open data: fixture ==')
  const opened = await session.open(fixtureUrl)
  check('title read', opened.meta.title === 'Browser Control Test', opened.meta)
  check('url read', String(opened.meta.url).startsWith('data:text/html'), opened.meta.url)

  console.log('== snapshot ==')
  const snapshot = await session.snapshot({ maxElements: 50, textChars: 800 })
  check('found heading', snapshot.headings.some((h) => h.includes('Browser Control Test')), snapshot.headings)
  check('found text', snapshot.text.includes('Static paragraph'), snapshot.text.slice(0, 120))
  check('matches button', snapshot.elements.some((line) => line.includes('button "Click me"')), snapshot.elements)
  check('matches textbox', snapshot.elements.some((line) => line.includes('textbox') && line.includes('Search field')), snapshot.elements)
  check('matches combobox options', snapshot.elements.some((line) => line.includes('combobox') && line.includes('Alpha')), snapshot.elements)
  check('combobox name is not its option list', !snapshot.elements.some((line) => line.includes('combobox "Alpha Beta"')), snapshot.elements)
  check('matches link href', snapshot.elements.some((line) => line.includes('link "A link"') && line.includes('#frag')), snapshot.elements)

  const buttonRef = refOf(snapshot.elements, 'button "Click me"')
  check('button ref assigned', typeof buttonRef === 'string' && /^e\d+$/.test(buttonRef), buttonRef)

  console.log('== click ==')
  const clicked = await session.click({ ref: buttonRef })
  check('click reports element', clicked.clicked.tag === 'button', clicked.clicked)
  const afterClick = await session.evaluate("document.getElementById('out').textContent")
  check('click handler ran', afterClick.value === 'clicked', afterClick)

  console.log('== type ==')
  const snap2 = await session.snapshot({ maxElements: 50 })
  const inputRef = refOf(snap2.elements, 'textbox "Search field"')
  check('input ref found', typeof inputRef === 'string', snap2.elements)
  const typed = await session.type({ ref: inputRef, text: 'hello world', clear: true, submit: false })
  check('typed value reported', typed.typed.value === 'hello world', typed.typed)
  const readValue = await session.evaluate("document.getElementById('q').value")
  check('typed value in DOM', readValue.value === 'hello world', readValue)

  console.log('== type clears previous value ==')
  await session.type({ ref: inputRef, text: 'second', clear: true, submit: false })
  const cleared = await session.evaluate("document.getElementById('q').value")
  check('clear replaced value', cleared.value === 'second', cleared)

  console.log('== select via type ==')
  const selectRef = refOf(snap2.elements, 'combobox')
  const selected = await session.type({ ref: selectRef, text: 'Beta', clear: false, submit: false })
  check('select chose option', selected.typed.value === 'b', selected.typed)

  console.log('== press key ==')
  await session.pressKey('Tab')
  const activeTag = await session.evaluate('document.activeElement ? document.activeElement.tagName : ""')
  check('press Tab moved focus', typeof activeTag.value === 'string', activeTag)

  console.log('== scroll ==')
  await session.open(fixtureUrl)
  const scrolled = await session.scroll({ direction: 'down', amount: 900 })
  const scrollY = await session.evaluate('Math.round(window.scrollY)')
  check('wheel scrolled page', Number(scrollY.value) > 500, scrollY)
  const toTop = await session.scroll({ direction: 'top' })
  const topY = await session.evaluate('Math.round(window.scrollY)')
  check('scroll top resets', Number(topY.value) === 0, toTop)

  console.log('== wait ==')
  const waited = await session.wait({ text: 'Static paragraph', timeoutMs: 3000 })
  check('wait finds text', waited.found === true, waited)
  const waitedMissing = await session.wait({ text: 'this-text-is-not-there-xyz', timeoutMs: 600 })
  check('wait times out', waitedMissing.found === false, waitedMissing)

  console.log('== screenshot ==')
  const shot = await session.screenshot({})
  check('screenshot file written', existsSync(shot.path) && statSync(shot.path).size > 1000, shot)
  check('screenshot path is png', shot.path.endsWith('.png'), shot.path)
  const fullShot = await session.screenshot({ fullPage: true })
  check('full page screenshot written', existsSync(fullShot.path) && statSync(fullShot.path).size > 1000, fullShot)
  const viewportShot = statSync(shot.path).size
  const fullPageShot = statSync(fullShot.path).size
  check('full page is larger', fullPageShot > viewportShot, { viewportShot, fullPageShot })

  console.log('== tabs ==')
  const tabsStart = await session.tabs()
  check('one tab initially', tabsStart.length >= 1, tabsStart)
  const created = await session.newTab(fixtureUrl)
  check('new tab opened', created.meta.title === 'Browser Control Test', created.meta)
  const tabsAfterNew = await session.tabs()
  check('tab count grew', tabsAfterNew.length > tabsStart.length, tabsAfterNew)
  const switched = await session.switchTab(1)
  check('switched tab', switched.meta.title === 'Browser Control Test', switched.meta)
  const closedTab = await session.closeTab(2)
  check('closed tab', typeof closedTab.closed.id === 'string', closedTab)

  console.log('== history ==')
  await session.open(fixtureUrl + '#frag')
  const back = await session.history('back')
  check('history back', String(back.meta.url).length > 0, back.meta)
  const forward = await session.history('forward')
  check('history forward', String(forward.meta.url).includes('#frag'), forward.meta)

  console.log('== eval ==')
  const sum = await session.evaluate('1 + 2')
  check('eval returns number', sum.value === 3, sum)
  const obj = await session.evaluate('({ a: 1, b: [2, 3] })')
  check('eval returns object', obj.value.b !== undefined && obj.value.b[1] === 3, obj)
  let threw = false
  try {
    await session.evaluate('throw new Error("boom")')
  } catch (error) {
    threw = String(error.message).includes('boom')
  }
  check('eval error propagates', threw)

  console.log('== attach reuse ==')
  const second = new BrowserSession(settings, {})
  const secondStatus = await second.status()
  check('second session sees endpoint', secondStatus.running === true, secondStatus)
  const secondMeta = await second.pageMeta()
  check('second session attaches', typeof secondMeta.url === 'string', secondMeta)
  second.dispose()

  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${passed} passed, ${failed} failed`)
} catch (error) {
  failed += 1
  console.error('\nunexpected failure:', error)
} finally {
  try {
    await session.closeBrowser()
    console.log('browser closed')
  } catch (error) {
    console.error('close failed:', error)
  }
  session.dispose()
  process.exitCode = failed === 0 ? 0 : 1
}
