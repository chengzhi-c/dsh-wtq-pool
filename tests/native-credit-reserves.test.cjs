const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const { setTimeout: sleep } = require('node:timers/promises')
const { test } = require('node:test')

// Use the installed runtime's libraries with a new profile, including its real config editor.
test('host and panel reserve edits survive concurrent writes, clearing, deletion and restart', {
  skip: !process.env.WTQ_DSH_RUNTIME && 'set WTQ_DSH_RUNTIME to the DSH runtime package directory',
}, async t => {
  const repo = path.join(__dirname, '..')
  const name = require('../package.json').name
  const ns = 'llm-dsh-xdpool'
  const root = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'reserve-profile-'))
  const dir = path.join(root, 'profile')
  const modules = path.join(dir, 'node_modules')
  const pkg = path.join(modules, name)
  const anchor = path.resolve(process.env.WTQ_DSH_RUNTIME, 'package.json')
  const host = createRequire(anchor)
  const configFile = path.join(dir, 'cordis.yml')
  const patchPath = path.join(dir, 'cordis.patch.yml')
  const authFile = path.join(root, 'accounts', 'auth.info')
  const scopes = ['@deepseek-ai', '@earendil-works']
  let ctx
  t.after(async () => {
    await ctx?.fiber.dispose()
    for (const scope of scopes) {
      const link = path.join(modules, scope)
      if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link)
    }
    fs.rmSync(root, { recursive: true, force: true })
  })
  // Windows keeps loaded native modules locked until exit, so use the host's existing binaries.
  Object.assign(process.env, { NARB_DISABLE_NATIVE_CACHE: '1', HOME: root, USERPROFILE: root, DSH_HOME: root, APPDATA: path.join(root, 'roaming'),
    LOCALAPPDATA: path.join(root, 'local'), XDG_CONFIG_HOME: root, WORKBUDDY_AUTH_FILE: authFile,
    WORKBUDDY_APP_EXECUTABLE: path.join(root, 'missing-app') })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: {
    models: [{ id: 'fixture', name: 'Fixture', maxInputTokens: 8192, maxOutputTokens: 1024 }],
  } }))
  fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
  for (const file of ['lib/index.js', 'package.json', 'cordis.patch.yml']) {
    fs.copyFileSync(path.join(repo, file), path.join(pkg, file))
  }
  for (const scope of scopes) fs.symlinkSync(path.join(path.dirname(anchor), 'node_modules', scope), path.join(modules, scope), 'junction')
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'reserve-fixture', private: true,
    dependencies: { [name]: require('../package.json').version }, dsh: { profile: { bundles: [name] } } }))
  const config = { authFile, sourceWorkbuddy: true, sourceTrae: false, sourceQoder: false,
    autoCheckin: { enabled: false }, distribution: 'sticky' }
  fs.writeFileSync(configFile, '[]\n')
  fs.writeFileSync(patchPath, JSON.stringify([{ id: ns, name, config }]))
  require('./ts-loader.cjs')
  const { ownSignInDir, legacyWorkBuddyAccountId } = require('../src/accounts.ts')
  const own = ownSignInDir(path.join(root, name))
  fs.mkdirSync(path.dirname(authFile), { recursive: true })
  fs.mkdirSync(own, { recursive: true })
  for (const [file, domain, account] of [
    [authFile, 'www.codebuddy.cn', { uin: '101', nickname: 'Fixture A' }],
    [path.join(own, 'workbuddy-b.info'), 'www.codebuddy.ai', { nickname: 'Fixture B' }],
  ]) fs.writeFileSync(file, JSON.stringify({ account, auth: { domain, accessToken: 'fixture-' + domain, expiresAt: Date.now() + 86400000 } }))

  const { boot, readProfilePatches, composeEntries } = host('@deepseek-ai/dsh-app-boot')
  const profile = { dir, patchPath, installAnchor: anchor, cwd: dir, home: root, name: 'fixture', startedBundles: [name], overlayPaths: [] }
  const disk = () => composeEntries([readProfilePatches('dsh', profile)]).find(row => row.id === ns).config.creditReserves
  const form = () => ctx.settings.describe().find(row => row.ns === ns).value.creditReserves
  const open = async () => {
    ctx = await boot('dsh', configFile, readProfilePatches('dsh', profile), async context => {
      context.provide('profileContext', profile)
      await context.plugin(host('@deepseek-ai/dsh-config-editor').ConfigEditor)
      await context.plugin(host('@deepseek-ai/dsh-settings').SettingsForms)
      await context.plugin(host('@deepseek-ai/dsh-llm').LlmRuntime)
    }, pathToFileURL(path.join(dir, 'package.json')).href)
    for (let i = 0; i < 200 && ctx.llm.listProviders().length !== 2; i++) await sleep(25)
    assert.equal(ctx.llm.listProviders().length, 2)
  }
  await open()
  const { onPanelInvoke: invoke } = createRequire(path.join(dir, 'package.json'))(name)
  const initial = await invoke('xd.state', {})
  assert.equal(initial.distribution, 'priority')
  assert.equal(ctx.settings.describe().find(row => row.ns === ns).value.distribution, 'priority')
  const accounts = initial.accounts
  const a = accounts.find(row => row.region === 'cn').id, b = accounts.find(row => row.region === 'global').id
  const legacy = legacyWorkBuddyAccountId({ nickname: 'Fixture B' })
  assert.notEqual(b, legacy)
  const hostSet = (id, value) => ctx.settings.mutate(ns, [{ op: 'set', path: ['creditReserves', id], value }])
  const panelSet = reserve => invoke('xd.setCreditReserve', { accountId: b, region: 'global', reserve })
  const panelReserves = state => Object.fromEntries(state.accounts.filter(row => row.creditReserve !== undefined).map(row => [row.id, row.creditReserve]))
  await hostSet(a, 70)
  await hostSet(legacy, 19)
  await panelSet(20)
  assert.deepEqual(form(), { [a]: 70, [b]: 20 })
  for (const [n, other] of [[71, 21], [72, 0], [73, 23]]) {
    const [, state] = await Promise.all([hostSet(a, n), panelSet(other)])
    const expected = other ? { [a]: n, [b]: other } : { [a]: n }
    t.diagnostic(`form=${JSON.stringify(form())} disk=${JSON.stringify(disk())} panel=${JSON.stringify(panelReserves(state))}`)
    for (const value of [form(), disk(), panelReserves(state)]) assert.deepEqual(value, expected)
  }
  await ctx.fiber.dispose()
  await open()
  const restarted = panelReserves(await invoke('xd.state', {}))
  t.diagnostic(`restart=${JSON.stringify(restarted)}`)
  for (const value of [form(), disk(), restarted]) assert.deepEqual(value, { [a]: 73, [b]: 23 })
  await hostSet(legacy, 7)
  await Promise.all([hostSet(a, 74), invoke('xd.setAccountState', { accountId: b, region: 'global', state: 'deleted' })])
  assert.deepEqual(form(), { [a]: 74 })
  assert.deepEqual(disk(), { [a]: 74 })
})
