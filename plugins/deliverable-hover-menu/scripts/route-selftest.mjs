// Regression self-test for the Host copy-route resolver against DSH 0.4.1 Workspace Files.
// It imports a temporary copy of index.js with the internal helpers exported; the plugin
// source and profile are not modified. Run: node scripts/route-selftest.mjs
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { resolve as resolvePath, isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'

const srcPath = fileURLToPath(new URL('../index.js', import.meta.url))
const tmp = join(tmpdir(), `dsh-deliverable-menu-selftest-${process.pid}-${Date.now()}.mjs`)
let mod
try {
  writeFileSync(tmp, readFileSync(srcPath, 'utf8') + '\nexport { resolveDeliveredPath, failureStatus, respondResolutionFailure }\n', 'utf8')
  mod = await import(pathToFileURL(tmp).href)
} finally {
  rmSync(tmp, { force: true })
}

let passed = 0
let failed = 0
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`ok ${passed + failed} - ${name}`) }
  else { failed++; console.log(`FAIL - ${name} ${detail}`) }
}
function makeResponse() {
  return {
    status: 0, body: null, writableEnded: false,
    writeHead(status) { this.status = status },
    end(text) { this.body = JSON.parse(text); this.writableEnded = true },
    destroy() {},
  }
}
function presented(path) {
  return {
    target: {
      type: 'deliverables/presented',
      data: { turn: 1, callId: 'call-1', files: [{ path }] },
    },
    session: { cwd: process.platform === 'win32' ? 'C:\\unused-legacy-cwd' : '/unused-legacy-cwd' },
  }
}
const root = process.platform === 'win32' ? 'C:\\work\\workspace' : '/work/workspace'
const rel = 'out/report.txt'
const expectedPath = resolvePath(root, rel)

async function scenario({ readResult, roots }) {
  const calls = { readEvent: [], scopeOf: [], stat: [] }
  const sessionId = 'session-test'
  const scope = { sessionId, roots }
  const ctx = {
    sessionQuery: { readEvent: async (request, signal) => { calls.readEvent.push({ request, signal }); return readResult } },
    workspaceFiles: {
      scopeOf: async (id, signal) => { calls.scopeOf.push({ id, signal }); return roots === undefined ? undefined : scope },
      stat: async (...args) => {
        calls.stat.push(args)
        const [gotScope, location] = args
        if (!gotScope || !Array.isArray(gotScope.roots)) throw new Error('old first argument shape')
        if (!location || typeof location !== 'object' || typeof location.path !== 'string' || !isAbsolute(location.path)) throw new Error('old location shape')
        return { absolutePath: location.path, version: 'v1', bytes: 1 }
      },
    },
    fs: {
      processPathFromHostPath: (p) => p,
      resolve: async (p) => p,
      processPath: (p) => p,
    },
    logger: { warn() {} },
  }
  let value, error
  try { value = await mod.resolveDeliveredPath(ctx, { sessionId, seq: 7, index: 0 }) } catch (e) { error = e }
  return { calls, scope, value, error }
}

// 1. New API shape, single local root, relative delivered path.
{
  const { calls, scope, value, error } = await scenario({ readResult: presented(rel), roots: [{ host: { kind: 'local' }, rootDir: root }] })
  check('calls sessionQuery.readEvent with original coordinates', calls.readEvent.length === 1 && calls.readEvent[0].request.sessionId === 'session-test' && calls.readEvent[0].request.seq === 7 && calls.readEvent[0].request.before === 0 && calls.readEvent[0].request.after === 0)
  check('calls workspaceFiles.scopeOf(sessionId, signal)', calls.scopeOf.length === 1 && calls.scopeOf[0].id === 'session-test' && calls.scopeOf[0].signal !== undefined)
  check('passes WorkspaceFileScope as first stat argument', !error && calls.stat.length === 1 && calls.stat[0][0] === scope, String(error))
  check('passes WorkspaceLocation object as second stat argument', !error && calls.stat[0][1] && typeof calls.stat[0][1] === 'object' && calls.stat[0][1].path === expectedPath, !error ? JSON.stringify(calls.stat[0][1]) : '')
  check('third stat argument is the signal', !error && calls.stat[0][2] instanceof AbortSignal)
  check('returns verified absolute path for relative declaration', value === expectedPath && error === undefined, String(error || value))
}
// 2. Absolute legacy declaration is passed through unchanged.
{
  const abs = process.platform === 'win32' ? 'D:\\deliveries\\report.txt' : '/deliveries/report.txt'
  const { value, error } = await scenario({ readResult: presented(abs), roots: [{ host: { kind: 'local' }, rootDir: root }] })
  check('accepts an absolute delivered path inside the Session scope', value === abs && error === undefined, String(error || value))
}
// 3. A Session with two local roots and a legacy relative path is ambiguous.
{
  const { calls, error } = await scenario({ readResult: presented(rel), roots: [{ host: { kind: 'local' }, rootDir: root }, { host: { kind: 'local' }, rootDir: root + '-2' }] })
  check('rejects ambiguous relative path with two local roots before stat', error && error.status === 409 && error.code === 'file-unavailable' && calls.stat.length === 0, String(error))
}
// 4. Two local roots with an absolute path is unambiguous and allowed.
{
  const abs = process.platform === 'win32' ? 'C:\\deliveries\\report.txt' : '/deliveries/report.txt'
  const { value, error } = await scenario({ readResult: presented(abs), roots: [{ host: { kind: 'local' }, rootDir: root }, { host: { kind: 'local' }, rootDir: root + '-2' }] })
  check('accepts an absolute path with two local roots', value === abs && error === undefined, String(error || value))
}
// 5. Exec-host-only scope cannot write the Host clipboard.
{
  const { calls, error } = await scenario({ readResult: presented(rel), roots: [{ host: { kind: 'exec-host', id: 'remote-1' }, rootDir: '/remote/ws' }] })
  check('rejects scope with no local root as 409', error && error.status === 409 && error.code === 'file-unavailable' && calls.stat.length === 0, String(error))
}
// 6. Missing Session scope -> 404.
{
  const { calls, error } = await scenario({ readResult: presented(rel), roots: undefined })
  check('returns 404 when scopeOf has no Session', error && error.status === 404 && error.code === 'file-unavailable' && calls.stat.length === 0, String(error))
}
// 7. New host-not-authorized / host-unavailable errors map to 409 JSON, not 500.
for (const code of ['workspace-file/host-not-authorized', 'workspace-file/host-unavailable']) {
  check(`failureStatus maps ${code} to 409`, mod.failureStatus({ code }) === 409)
  const res = makeResponse()
  mod.respondResolutionFailure({ logger: { warn() {} } }, res, { code })
  check(`respondResolutionFailure produces 409 file-unavailable for ${code}`, res.status === 409 && res.body.ok === false && res.body.code === 'file-unavailable', JSON.stringify(res.body))
}
// 8. Old 404 mapping remains.
check('failureStatus keeps missing file/session codes at 404', ['session/not-found', 'workspace-file/not-found', 'workspace-file/not-regular-file', 'SESSION_QUERY_SESSION_NOT_FOUND', 'SESSION_QUERY_EVENT_NOT_FOUND', 'ENOENT', 'ENOTDIR'].every((code) => mod.failureStatus({ code }) === 404))
check('inject no longer requires removed sandboxPolicy fallback', Array.isArray(mod.inject) && !mod.inject.includes('sandboxPolicy') && mod.inject.includes('workspaceFiles'))

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
