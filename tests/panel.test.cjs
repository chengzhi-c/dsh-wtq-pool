const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')
const { WebServer } = require('@deepseek-ai/dsh-host-webserver')
const { root } = require('../tools/ts-loader.cjs')
const { registerPanelRoutes, PANEL_BASE } = require('../src/web-panel.ts')

const panel = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.js'), 'utf8')
const tick = () => new Promise(resolve => setImmediate(resolve))

function element(tag = 'div') {
  return {
    tagName: tag.toUpperCase(), textContent: '', value: '', disabled: false,
    children: [], attributes: {}, className: '', classList: { toggle() {}, add() {} },
    get childElementCount() { return this.children.length },
    get firstChild() { return this.children[0] },
    setAttribute(name, value) { this.attributes[name] = String(value) },
    getAttribute(name) { return this.attributes[name] ?? null },
    addEventListener(name, handler) { this[name] = handler },
    appendChild(child) { this.children.push(child); return child },
    append(...children) { this.children.push(...children) },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1) },
    querySelector() { return element() },
    querySelectorAll() { return this.children },
  }
}

function renderFixture() {
  const nodes = {}
  const document = {
    documentElement: { lang: 'zh-CN' }, createElement: element,
    getElementById: id => nodes[id] ??= element(),
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
  }
  const context = vm.createContext({ document, window: {} })
  vm.runInContext(panel, context)
  context.state = { autoCheckin: { enabled: false, hours: [9], perAccountDevice: true } }
  context.render = context.paintAutoNote = context.paintKeepAliveNote = () => {}
  return { context, button: context.$('traeCheckinMode') }
}

test('an older panel only submits the edited setting and keeps unsaved hours', async () => {
  const { context, button } = renderFixture()
  const patches = []
  const confirmations = []
  context.runBusy = (_, work) => work()
  context.invoke = async (name, patch) => patches.push([name, structuredClone(patch)])
  context.confirmGrowth = async message => { confirmations.push(message); return false }
  context.state.autoCheckin.enabled = true
  context.renderAutoCheckin()
  const hours = context.$('autoHours')
  hours.value = '11,21'
  hours.input()
  button.click()
  await tick()
  assert.deepEqual(patches.pop(), ['xd.setAutoCheckin', { perAccountDevice: false }])
  context.renderAutoCheckin()
  assert.equal(hours.value, '11,21')
  context.$('autoHoursSave').click()
  await tick()
  assert.deepEqual(patches.pop(), ['xd.setAutoCheckin', { hours: [11, 21] }])
  context.state.autoCheckin.hours = [12]
  context.renderAutoCheckin()
  assert.equal(hours.value, '12')

  const [on, off] = context.$('autoControl').children
  await on.click()
  assert.deepEqual(patches, [])
  hours.value = '25'
  hours.input()
  await off.click()
  await tick()
  assert.deepEqual(patches.pop(), ['xd.setAutoCheckin', { enabled: false }])
  context.state.autoCheckin.enabled = false
  context.renderAutoCheckin()
  assert.equal(hours.value, '25')
  await on.click()
  assert.deepEqual(confirmations, [context.t('auto.enableConfirm')])
  assert.deepEqual(patches, [])
  context.confirmGrowth = async () => true
  await on.click()
  assert.deepEqual(patches, [['xd.setAutoCheckin', { enabled: true }]])
})

test('run now asks about spending even when WorkBuddy looks disabled', async () => {
  const { context } = renderFixture()
  const calls = []
  context.state.sources = { workbuddy: false, trae: true }
  context.runBusy = (_, work) => work()
  context.invoke = async name => calls.push(name)
  context.confirmGrowth = async message => { calls.push(message); return false }
  const run = context.$('autoRunNow')
  await run.click()
  assert.deepEqual(calls, [context.t('auto.runConfirm')])
  context.confirmGrowth = async () => true
  await run.click()
  assert.deepEqual(calls, [context.t('auto.runConfirm'), 'xd.runCheckinNow'])
})

test('only an explicit zero clears the credit reserve', () => {
  const { context } = renderFixture()
  const saved = []
  context.setCreditReserve = (_, value) => saved.push(value)
  const account = { id: 'A', creditReserve: 50 }
  const [, input, , save] = context.reserveRow(account).children
  for (const value of ['50', '-1', '0.9', '40.5', '1e-999', '']) {
    input.value = value
    input.input()
    input.keydown({ key: 'Enter' })
    assert.equal(save.disabled, true, value)
  }
  assert.deepEqual(saved, [])
  assert.equal(context.reserveRow(account).children[3].disabled, true)
  input.value = '40'
  input.input()
  input.keydown({ key: 'Enter' })
  input.value = '0'
  input.input()
  assert.equal(save.disabled, false)
  save.click()
  assert.deepEqual(saved, [40, 0])
})

function panelRpc(t, invoke) {
  const ledger = { exact: new Map(), prefixes: new Map() }
  registerPanelRoutes({ webServer: { register: route => WebServer.prototype.register.call(ledger, route) } }, {
    pluginRoot: root, logger: { warn() {} }, effect: mount => t.after(mount()), invoke,
  })
  const url = PANEL_BASE + '/invoke'
  const { handler } = WebServer.prototype.match.call(ledger, url)
  return async (body, { address = '127.0.0.1', headers } = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), {
      url, method: 'POST', socket: { remoteAddress: address },
      headers: { host: 'localhost:3000', 'content-type': 'application/json', ...headers },
    })
    const res = Object.assign(new EventEmitter(), {
      writeHead(status) { this.status = status }, end(data) { this.body = String(data) },
    })
    await handler(req, res)
    return res
  }
}

test('panel RPC rejects remote peers, cross-site callers and invalid requests before dispatch', async t => {
  const calls = []
  const send = panelRpc(t, async (...args) => { calls.push(args) })
  const validBody = { channel: 'xd.setSource', payload: { source: 'workbuddy', enabled: false } }
  const remote = await send(validBody, {
    address: '192.0.2.20',
    headers: { origin: 'http://localhost:3000', 'x-forwarded-for': '127.0.0.1' },
  })
  assert.equal(remote.status, 403)
  assert.deepEqual(calls, [])
  const unknown = await send({ channel: 'xd.unknown', payload: {} })
  assert.equal(unknown.status, 400)
  assert.match(unknown.body, /unsupported channel/)
  assert.equal((await send(validBody, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await send(validBody, { headers: { origin: 'http://evil.example' } })).status, 403)
  assert.equal((await send(validBody, { headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await send({ ...validBody, padding: 'x'.repeat(70_000) })).status, 413)
  for (const body of ['', '{', 'null', '{"channel":"xd.state","payload":[]}']) {
    assert.equal((await send(body)).status, 400)
  }
  assert.deepEqual(calls, [])
})
