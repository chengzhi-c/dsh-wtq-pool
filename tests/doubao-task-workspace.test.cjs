const assert = require('node:assert/strict')
const { test } = require('node:test')
require('../tools/ts-loader.cjs')

const { taskWorkspaceOperationsToDshCalls } = require('../src/doubao-dock/doubao/tools.ts')

test('tool isolation allows only unique names from the fixed Harness catalogue', () => {
  const { isolatedHostTools } = require('../src/doubao-dock/doubao/tool-policy.ts')
  const tools = [{ name: 'read' }, { name: 'write' }, { name: 'write' }, { name: 'run_code' }, { name: 'subagent_fork' }, { name: 'plugin_private' }]
  assert.deepEqual(isolatedHostTools(tools).map(tool => tool.name), ['read', 'subagent_fork'])
})

function readTool(name = 'read_file', parameters = {}) {
  return { type: 'function', function: { name, parameters: {
    type: 'object', properties: { path: { type: 'string' } },
    required: ['path'], additionalProperties: false, ...parameters,
  } } }
}

const readFileTool = readTool()

test('workspace reads normalize paths and reject undeclared or incompatible tools', () => {
  const result = taskWorkspaceOperationsToDshCalls({
    operations: [{ type: 'read_file', path: './notes//result.txt' }],
  }, [readFileTool])

  assert.equal(result.calls.length, 1)
  assert.equal(result.calls[0].name, 'read_file')
  assert.deepEqual(JSON.parse(result.calls[0].arguments), { path: 'notes/result.txt' })

  const operation = { operations: [{ type: 'read_file', path: 'notes/result.txt' }] }
  const incompatibleTool = readTool('read_file', {
    properties: { path: { type: 'string' }, revision: { type: 'integer' } },
    required: ['path', 'revision'],
  })
  assert.deepEqual(taskWorkspaceOperationsToDshCalls(operation, [readTool('read_private')]).calls, [])
  assert.deepEqual(taskWorkspaceOperationsToDshCalls(operation, [incompatibleTool]).calls, [])
})

test('append_file uses write only when the declaration supports appending', () => {
  const operation = { type: 'append_file', path: 'notes.txt', content: 'next' }
  const properties = { path: { type: 'string' }, content: { type: 'string' } }
  const write = { type: 'function', function: { name: 'write', parameters: { type: 'object', properties, additionalProperties: false } } }
  const append = () => taskWorkspaceOperationsToDshCalls({ operations: [operation] }, [write]).calls
  assert.deepEqual(append(), [])
  properties.mode = { enum: ['replace', 'append'] }
  const [call] = append()
  assert.equal(call?.name, 'write')
  assert.deepEqual(JSON.parse(call.arguments), { path: 'notes.txt', content: 'next', mode: 'append' })
})

test('native workspace reads reject paths outside the relative workspace', () => {
  const invalidPaths = [
    '/private/result.txt',
    String.fromCharCode(92) + String.fromCharCode(92) + 'server/share/result.txt',
    'C:/private/result.txt',
    '../private/result.txt',
    'notes/../private/result.txt',
    'notes/' + String.fromCharCode(0) + 'result.txt',
  ]

  for (const path of invalidPaths) {
    const result = taskWorkspaceOperationsToDshCalls({
      operations: [{ type: 'read_file', path }],
    }, [readFileTool])
    assert.deepEqual(result.calls, [], path)
  }
})
