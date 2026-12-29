import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8')

// Exercise the distributed client with just the services exposed by the DSH slot.
function mount(fetch) {
  let entry, component, messages
  const window = { __ModuleLoader__: { load: value => { entry = value } } }
  runInNewContext(source, { window, fetch, AbortSignal })
  assert.equal(entry.id, 'dsh-skydive')

  let cursor
  const hooks = []
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children: children.filter(Boolean) }),
    useRef: value => hooks[cursor++] ??= { current: value },
    useState(value) {
      const index = cursor++
      return [hooks[index] ??= value, next => { hooks[index] = next }]
    },
  }
  const modules = { react, '@deepseek-ai/dsh-client-ui-primitives': { Tooltip: 'Tooltip', Toast: 'Toast' } }
  const client = entry.factory(id => modules[id])
  client.apply({
    effect: setup => setup(),
    locale: { register: (_, dictionary) => { messages = dictionary.zh } },
    slots: {
      inject(name, setup) { assert.equal(name, 'sidebar.footer.action'); setup() },
      register(options, render) {
        assert.equal(options.name, 'sidebar.footer.action')
        component = render
      },
    },
  })
  return (wide = true) => {
    cursor = 0
    const root = component({ wide, t: key => messages[key] })
    const tooltip = root.children.find(child => child.type === 'Tooltip')
    const toast = root.children.find(child => child.type === 'Toast')
    return { tooltip: tooltip.props, button: tooltip.children[0].props, toast: toast?.props }
  }
}

test('the sidebar offers an accessible button without an active chat or an automatic launch', () => {
  let calls = 0
  const render = mount(() => { calls++ })
  for (const wide of [true, false]) {
    const { tooltip, button } = render(wide)
    assert.equal(button['aria-label'], 'Skydive')
    assert.equal(tooltip.label, 'Skydive')
    assert.equal(button.type, 'button')
    assert.equal(button.disabled, false)
  }
  assert.equal(calls, 0)
})

test('concurrent clicks send only one fixed, same-origin request and a later click can reopen', async () => {
  const calls = []
  let complete
  const request = new Promise(resolve => { complete = resolve })
  const render = mount((path, options) => { calls.push({ path, options }); return request })
  const { onClick } = render().button
  const first = onClick()
  await onClick()
  assert.equal(calls.length, 1)
  assert.equal(render().button.disabled, true)
  assert.match(render().tooltip.label, /正在打开/)
  const [{ path, options }] = calls
  assert.equal(path, '/api/skydive/open')
  assert.equal(options.method, 'POST')
  assert.equal(options.mode, 'same-origin')
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers['Content-Type'], 'application/json')
  assert.equal(options.body, '{}')
  complete(new Response(null, { status: 202 }))
  await first
  assert.equal(render().button.disabled, false)
  assert.equal(render().toast, undefined)
  await render(false).button.onClick()
  assert.equal(calls.length, 2)
})

test('the Host error is displayed and retry clears it on success', async () => {
  const responses = [Response.json({ message: '未找到应用' }, { status: 404 }), new Response()]
  const render = mount(async () => responses.shift())
  await render().button.onClick()
  const { button, toast } = render()
  assert.equal(button.disabled, false)
  assert.equal(toast.text, '未找到应用')
  assert.equal(toast.actions[0].label, '重试')
  await toast.actions[0].onClick()
  assert.equal(render().toast, undefined)
})

test('denied, offline and malformed errors leave the button usable', async () => {
  for (const [fetch, expected] of [
    [async () => new Response(null, { status: 403 }), /授权/],
    [async () => { throw new TypeError('offline') }, /连接/],
    [async () => new Response('<html>', { status: 500 }), /检查插件/],
  ]) {
    const render = mount(fetch)
    await render().button.onClick()
    assert.match(render().toast.text, expected)
    assert.equal(render().button.disabled, false)
  }
})
