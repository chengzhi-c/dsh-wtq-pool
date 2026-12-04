'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const script = fs.readFileSync(path.join(__dirname, '../renderer/panel.js'), 'utf8').replace(/\bboot\(\);\s*$/, '')
function panel(storage) {
  const doc = { documentElement: { lang: 'en' }, createElement: () => ({}) }
  doc.createElementNS = (namespace, tag) => ({ ...doc.createElement(tag), namespaceURI: namespace })
  const ctx = vm.createContext({ window: { localStorage: storage }, document: doc })
  vm.runInContext(script, ctx)
  return ctx
}

const accounts = Object.freeze([
  { id: 'a', label: 'Pool 10', expiresAt: '2030-01-02T00:00:00Z', credits: { total: 0 } },
  { id: 'b', label: 'Pool 2', expiresAt: Date.UTC(2030, 0, 1), usage: { credits: { total: 2.5 } } },
  { id: 'c', label: 'pool 2', expiresAt: Date.UTC(2030, 0, 1), credits: { total: 12 } },
  { id: 'd', label: 'Pool 11', expiresAt: 0, usage: { plan: { name: 'Pro' } } },
  { id: 'e', label: 'Pool 12' },
])

for (const [order, expected] of Object.entries({
  default: 'abcde', tokenAsc: 'bcade', tokenDesc: 'abcde', creditsDesc: 'cbade',
  creditsAsc: 'abcde', nameAsc: 'bcade', nameDesc: 'edabc',
})) {
  test(`account list ${order} preserves routing order and puts missing values last`, () => {
    const ctx = panel()
    assert.equal(Array.from(ctx.sortedAccounts(accounts, order), row => row.id).join(''), expected)
    assert.equal(accounts.map(row => row.id).join(''), 'abcde')
  })
}

test('sort categories and direction retain the saved order through changes and reload', () => {
  const saved = new Map([['wtq-pool.account-sort', 'creditsDesc']])
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) }
  const ctx = panel(storage)
  ctx.document.createElement = tag => ({
    tag, children: [], attributes: {},
    appendChild(child) { this.children.push(child) }, append(...children) { this.children.push(...children) },
    addEventListener(event, handler) { this[event] = handler },
    setAttribute(key, value) { this.attributes[key] = value },
  })
  let sort, direction
  ctx.render = () => {
    const tools = ctx.distributionControl('workbuddy', accounts).children[1].children
    sort = tools.find(node => node.tag === 'select')
    direction = tools.find(node => node.id === 'account-sort-direction-workbuddy')
  }
  ctx.render()
  assert.deepEqual(Array.from(sort.children, option => option.value), ['default', 'token', 'credits', 'name'])
  assert.equal(sort.value, 'credits')
  assert.match(direction.attributes['aria-label'], /descending.*ascending/i)
  direction.click()
  assert.equal(Array.from(ctx.sortedAccounts(accounts, ctx.accountSort), row => row.id).join(''), 'abcde')
  sort.value = 'name'; sort.change()
  assert.equal(ctx.accountSort, 'nameAsc')
  direction.click()
  assert.equal(Array.from(ctx.sortedAccounts(accounts, ctx.accountSort), row => row.id).join(''), 'edabc')
  sort.value = 'token'; sort.change()
  assert.equal(ctx.accountSort, 'tokenDesc')
  const reopened = panel(storage)
  reopened.document.createElement = ctx.document.createElement
  const restored = reopened.distributionControl('workbuddy', accounts).children[1].children
  assert.equal(restored.find(node => node.tag === 'select').value, 'token')
  assert.match(restored.find(node => node.id === direction.id).attributes['aria-label'], /descending.*ascending/i)
  sort.value = 'default'; sort.change()
  assert.equal(direction.disabled, true)
  sort.value = 'token'; sort.change()
  assert.equal(direction.disabled, false)
  assert.equal(ctx.accountSort, 'tokenAsc')
})

test('token countdown distinguishes just-expired from still-live tokens and keeps sub-hour precision', () => {
  const ctx = panel()
  const now = Date.UTC(2030, 0, 1)
  vm.runInContext(`Date.now = () => ${now}`, ctx)
  assert.equal(ctx.tokenChip(now - 1).textContent, 'token expired')
  assert.equal(ctx.tokenChip(now).textContent, 'token expired')
  assert.equal(ctx.tokenChip(now + 1).textContent, 'token expires in 1 min')
  assert.equal(ctx.tokenChip(now + 40 * 60000).textContent, 'token 40 min')
  assert.equal(ctx.tokenChip(0).textContent, 'no token expiry reported')
})

test('a repaint keeps focus on a keyed control only while that account is present', () => {
  const { locateControl } = panel()
  const nodes = [{ id: 'account-a', textContent: 'Remove' }, { id: 'account-c', textContent: 'Remove' }]
  const host = { querySelectorAll: () => nodes }
  const record = { kind: 'button', id: 'account-c', at: 0, total: 2, label: '' }
  assert.equal(locateControl(host, record), nodes[1])
  assert.equal(locateControl(host, { ...record, id: 'account-b' }), null)
})

test('a disclosure survives an immediate repaint and stays with its source, region and account ID', () => {
  const fold = { setAttribute() {} }
  let current
  const group = { querySelector: selector => selector === '.account-fold' ? fold : (current.open ? null : current) }
  const ctx = panel()
  ctx.document.createElement = tag => ({
    tag, children: [], dataset: {}, classList: { add() {} },
    appendChild(child) { this.children.push(child) }, append(...children) { this.children.push(...children) },
    addEventListener(event, handler) { this[event] = handler }, closest: () => group,
  })
  function row(source, region, id, app) {
    const account = { label: 'Same display name', region, id, app }
    current = ctx.accountDisclosure(source, account, ctx.document.createElement('span'))
    return current
  }
  const original = row('qoder', 'cn', 'one')
  assert.equal(original.open, false)
  original.children[0].click({ preventDefault() {} })
  assert.equal(row('qoder', 'cn', 'one').open, true)
  assert.equal(row('qoder', 'cn', 'two').open, false)
  assert.equal(row('qoder', 'global', 'one').open, false)
  assert.equal(row('trae', 'cn', 'one').open, false)
  row('qoder', 'cn', 'one').children[0].click({ preventDefault() {} })
  assert.equal(row('qoder', 'cn', 'one').open, false)
  for (const app of ['Trae CN', 'TRAE SOLO CN', 'Trae CLI']) {
    const card = row('trae', 'cn', app, app)
    assert.equal(card.open, false)
    assert.ok(card.children[0].children.some(child => child.textContent === app),
      'the sign-in source is visible before expanding its account')
  }
})

test('an open credit reserve explanation follows its account through a reorder', () => {
  const ctx = panel()
  ctx.document.createElement = () => ({
    children: [], open: false,
    appendChild(child) { this.children.push(child) }, setAttribute() {},
    addEventListener(event, callback) { this[event] = callback },
  })
  const note = id => ctx.reserveRow({ id }).children.at(-1)
  const original = note('a/b'), summary = original.children[0]
  assert.ok(summary.id, 'the keyboard focus record needs a stable account-specific ID')
  summary.click({ preventDefault() {} })
  const other = note('a'), rebuilt = note('a/b')
  assert.equal(rebuilt.open, true)
  assert.equal(other.open, false)
  const host = { querySelectorAll: () => [other.children[0], rebuilt.children[0]] }
  assert.equal(ctx.locateControl(host, { kind: 'summary', id: summary.id, at: 0, total: 2 }), rebuilt.children[0])
})
