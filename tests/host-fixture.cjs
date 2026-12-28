const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { root, transpile } = require('../tools/ts-loader.cjs')

const entry = path.join(root, 'src/host.ts')
const source = transpile(fs.readFileSync(entry, 'utf8'))

function loadHost({ plugin = {}, modules = {}, ...globals } = {}) {
  const context = vm.createContext({
    require(name) {
      if (name.startsWith('node:')) return require(name)
      if (name === './pi-compat') return { pi: { plugin } }
      const key = name.slice(2)
      return modules[key] ?? require('../src/' + key + '.ts')
    },
    module: { exports: {} }, exports: {}, __dirname: path.dirname(entry),
    AbortController, AbortSignal, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    fetch, structuredClone, ...globals,
  })
  const run = code => vm.runInContext(code, context)
  vm.runInContext(source, context, { filename: entry })
  return { context, run, invoke: context.onPanelInvoke }
}

module.exports = { loadHost }
