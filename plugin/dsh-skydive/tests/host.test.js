import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { registerRoutes } from '../host/index.js'
import { createLauncher } from '../host/launcher.js'

// No test starts a native app, opens a user's profile, or needs macOS.
const app = '/Users/example/Some Folder/app/build/MiniSkydive.app'
const binary = app + '/Contents/MacOS/MiniSkydive'

function native(overrides = {}) {
  const opens = []
  const launcher = createLauncher({
    target: () => app,
    resolve: path => path,
    async execute(file, args) {
      switch (file) {
        case '/usr/bin/plutil':
          return JSON.stringify({
            CFBundleIdentifier: 'ai.miniskydive.app',
            CFBundleExecutable: 'MiniSkydive',
            ...overrides.info,
          })
        case '/usr/bin/codesign':
          assert.deepEqual(args, ['--verify', '--strict', app])
          if (overrides.unsigned) throw new Error('invalid signature')
          return ''
        case '/bin/ps': return overrides.processes ?? ''
        case '/usr/bin/open':
          opens.push(args)
          if (overrides.fail) throw new Error('private diagnostic: ' + app)
          return ''
        default: assert.fail(file)
      }
    },
    ...overrides,
  })
  return { launcher, opens }
}

test('status does not launch, concurrent opens merge, and a later reopen uses the same bundle', async () => {
  const state = {}
  const { launcher, opens } = native(state)
  assert.deepEqual(await launcher.status(), { available: true, running: false })
  assert.equal(opens.length, 0)
  const results = await Promise.all([launcher.open(), launcher.open()])
  assert.deepEqual(results.map(result => result.status), [202, 202])
  assert.deepEqual(opens, [[app]])
  state.processes = '/bin/zsh\n' + binary + '\n'
  assert.deepEqual(await launcher.status(), { available: true, running: true })
  assert.equal((await launcher.open()).status, 202)
  assert.deepEqual(opens, [[app], [app]])
})

test('an invalid, redirected, unsigned or conflicting bundle is never launched', async () => {
  for (const overrides of [
    { target: () => 'MiniSkydive.app' },
    { target: () => '/Applications/Other.app' },
    { target: () => { throw new Error('missing file') } },
    { resolve: path => path === binary ? '/other' : path },
    { info: { CFBundleIdentifier: 'other' } },
    { info: { CFBundleExecutable: 'other' } },
    { unsigned: true },
    { processes: '/Applications/MiniSkydive.app/Contents/MacOS/MiniSkydive\n' },
  ]) {
    const { launcher, opens } = native(overrides)
    assert.deepEqual(await launcher.status(), { available: false, running: false })
    assert.equal((await launcher.open()).status, overrides.processes ? 409 : 404)
    assert.equal(opens.length, 0)
  }
})

test('launch failure does not leak diagnostics or poison retries', async () => {
  const state = { fail: true }
  const { launcher } = native(state)
  const failed = await launcher.open()
  assert.equal(failed.status, 502)
  assert.ok(!JSON.stringify(failed).includes(app))
  state.fail = false
  assert.equal((await launcher.open()).status, 202)
})

async function fixture(t, localMac = true) {
  const routes = new Map()
  const disposers = []
  const { launcher, opens } = native()
  const ctx = {
    connection: { allowsRemoteAuthorities: false },
    webServer: {
      host: '127.0.0.1',
      protocol: 'http:',
      register(route) {
        assert.equal(route.kind, 'exact')
        assert.equal(route.auth, 'required')
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    effect: setup => disposers.push(setup()),
  }
  registerRoutes(ctx, launcher, localMac)
  const peer = { principal: { kind: 'owner' } }
  const server = createServer((req, res) => {
    const route = routes.get(req.url.split('?')[0])
    route.handler(req, res, peer)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    disposers.forEach(dispose => dispose())
    assert.equal(routes.size, 0)
  })
  ctx.webServer.port = server.address().port
  const origin = 'http://127.0.0.1:' + ctx.webServer.port
  const request = (path, options) => fetch(origin + '/api/skydive/' + path, options)
  const open = (body = '{}', headers = {}, path = 'open') => request(path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body,
  })
  return { request, open, opens, peer, ctx }
}

test('the owner can query status without a chat and open the fixed app', async t => {
  const { request, open, opens } = await fixture(t)
  const status = await request('status')
  assert.equal(status.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await status.json(), { available: true, running: false })
  assert.equal((await request('open')).status, 405)
  assert.equal((await open(' { } ', { 'content-type': 'application/json; charset=utf-8' })).status, 202)
  assert.deepEqual(opens, [[app]])
})

test('reject untrusted requests and payloads without invoking open', async t => {
  const { open, request, opens, peer, ctx } = await fixture(t)
  for (const body of ['[]', 'null', '{"appPath":"/tmp"}', '{}'.padStart(300)]) {
    assert.equal((await open(body)).status, 400)
  }
  assert.equal((await open('{}', {}, 'open?path=other')).status, 400)
  assert.equal((await open('{}', { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await request('open', { method: 'POST', body: '{}' })).status, 403)
  assert.equal((await open('{}', { origin: 'http://example.org' })).status, 403)
  assert.equal((await open('{}', { 'x-forwarded-for': '127.0.0.1' })).status, 403)
  ctx.webServer.host = '0.0.0.0'
  assert.equal((await open()).status, 403)
  ctx.webServer.host = '127.0.0.1'
  ctx.connection.allowsRemoteAuthorities = true
  assert.equal((await open()).status, 403)
  ctx.connection.allowsRemoteAuthorities = false
  peer.principal.kind = 'guest'
  assert.equal((await open()).status, 403)
  assert.equal((await request('status')).status, 403)
  assert.deepEqual(opens, [])
})

test('a remote or unsupported host cannot launch apps', async t => {
  const { open, opens } = await fixture(t, false)
  assert.equal((await open()).status, 403)
  assert.deepEqual(opens, [])
})
