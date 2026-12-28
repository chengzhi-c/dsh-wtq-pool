const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { BlockAssembler, attributionHeaders } = require('@deepseek-ai/dsh-llm')
require('../tools/ts-loader.cjs')
const { DoubaoWorkService, doubaoWork, DOUBAO_PROVIDER_ID } = require('../src/doubao-work.ts')
const { DoubaoClient } = require('../src/doubao-dock/doubao/client.ts')
const { DockStore } = require('../src/doubao-dock/store.ts')
const { parseModels, parseQuota, PATHS } = require('../src/doubao-dock/doubao/protocol.ts')
const { buildWorkPrompt, createDoubaoAdapter } = require('../src/doubao-dock/adapter.ts')
const { parseToolCalls, validateDeclaredToolCalls } = require('../src/doubao-dock/doubao/tools.ts')
const { FileConversationStore, MemoryConversationStore } = require('../src/doubao-dock/conversations.ts')
const { createDoubaoWorkAdapter } = require('../src/doubao-adapter.ts')

const session = { cookie: 'sessionid=fixture', userAgent: 'test', query: { aid: '1', device_id: '2' } }
const item = { default_mode: 1, model_item_key: 'work', name: 'Work' }
const menu = (...items) => ({ data: { entry_list: [{ active_switch_conf: { menu_conf: { item_list: items } } }] } })

function scratch(t, prefix) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('Doubao stops a challenged generation without resubmitting the prompt', async t => {
  const denied = () => Response.json({ code: 710022004, decision: { type: 'verify' } }, { status: 403 })
  const send = t.mock.method(globalThis, 'fetch', async () => denied())
  const browserRequest = t.mock.fn(async () => ({ response: denied(), cookie: session.cookie }))
  const client = new DoubaoClient({ session, browserRequest })
  const model = { ...parseModels(menu(item))[0], enabled: true }
  await assert.rejects(Array.fromAsync(client.streamWorkChat('hello', { model })), { code: 'RISK_CHALLENGE' })
  assert.equal(send.mock.callCount(), 1)
  assert.equal(browserRequest.mock.callCount(), 0)
})

test('tool calls reject integers that cannot be preserved and keep string identifiers', () => {
  const lookupTool = type => ({ type: 'function', function: {
    name: 'lookup', parameters: { type: 'object', properties: { id: { type } }, required: ['id'], additionalProperties: false },
  } })
  const integerTool = lookupTool('integer')
  const stringTool = lookupTool('string')
  const fence = body => '```doubao-tool\n' + body + '\n```'
  const single = parseToolCalls(fence('{"name":"lookup","arguments":{"id":9007199254740993}}'), [integerTool])
  assert.equal(single.calls.length, 0)
  assert.equal(single.rejectedCalls, true)
  assert.deepEqual(single.rejectedReasons, ['imprecise-number'])
  const adjacent = parseToolCalls(fence('[{"name":"lookup","arguments":{"id":9007199254740992}},{"name":"lookup","arguments":{"id":9007199254740993}}]'), [integerTool])
  assert.equal(adjacent.calls.length, 0)
  assert.equal(adjacent.rejectedCalls, true)
  assert.ok(adjacent.rejectedReasons.includes('imprecise-number'))
  const boundary = parseToolCalls(fence('[{"name":"lookup","arguments":{"id":9007199254740990}},{"name":"lookup","arguments":{"id":9007199254740991}}]'), [integerTool])
  assert.equal(boundary.rejectedCalls, false)
  assert.deepEqual(boundary.calls.map(call => JSON.parse(call.arguments).id), [9007199254740990, 9007199254740991])
  const identifier = parseToolCalls(fence(JSON.stringify({ name: 'lookup', arguments: { id: '9007199254740993' } })), [stringTool])
  assert.equal(identifier.rejectedCalls, false)
  assert.deepEqual(JSON.parse(identifier.calls[0].arguments), { id: '9007199254740993' })
  const native = validateDeclaredToolCalls([{ id: 'call_1', name: 'lookup', arguments: '{"id":9007199254740993}' }], [integerTool])
  assert.equal(native.rejected, true)
  assert.ok(native.rejectedReasons.includes('imprecise-number'))
})

test('Harness streams Doubao text and a declared tool through the same prepared model', async () => {
  const delta = (text, id) => 'event: CHUNK_DELTA\ndata: ' + JSON.stringify({ text, id }) + '\n\n'
  let headers, sentPrompt, asyncTasks = 0
  const readResponse = delta('Done.\n``', 'answer') + delta('`doubao-tool\n{"name":"read","arguments":{}}\n```')
  let response = readResponse
  let end = 'data: [DONE]\n\n'
  const adapter = createDoubaoAdapter({
    getAccount: () => ({ id: 'test', session }),
    getModels: () => parseModels(menu(item, { ...item, model_item_key: 'hidden' })).map(model => ({ ...model, enabled: model.id === 'work:chat' })),
    createClient: () => new DoubaoClient({ session, requestForTests: async (url, init) => {
      if (new URL(url).pathname === PATHS.asyncStream) { asyncTasks++; return new Response('') }
      headers = new Headers(init.headers)
      sentPrompt = JSON.parse(init.body).messages[0].content_block.at(-1).content.text_block.text
      return new Response(response + end)
    } }),
  })
  await assert.rejects(adapter.prepareCall(DOUBAO_PROVIDER_ID, 'hidden:chat'), { code: 'UNKNOWN_MODEL' })
  const prepared = await adapter.prepareCall(DOUBAO_PROVIDER_ID, 'work:chat')
  const assembler = new BlockAssembler()
  const request = {
    model: 'work:chat', messages: [{ role: 'user', content: [{ type: 'text', text: 'read' }] }],
    tools: [{ name: 'read', parameters: { type: 'object' } }],
  }
  for await (const chunk of prepared.stream(request)) assembler.push(chunk)
  assert.deepEqual(assembler.finish, { kind: 'tool-calls' })
  const [text, tool] = assembler.blocks()
  assert.equal(text.text.trim(), 'Done.')
  assert.equal(tool.name, 'read')
  for (const [name, value] of Object.entries(attributionHeaders())) assert.equal(headers.get(name), value)
  response = 'event: FETCH_STREAM\ndata: {"fetch_type":2,"fetch_key":"cloud-task"}\n\n'
  const delegated = await Array.fromAsync(prepared.stream(request))
  assert.equal(asyncTasks, 0)
  assert.equal(delegated.at(-1).reason.kind, 'error')
  assert.match(delegated.at(-1).reason.failure.message, /本机工具/)
  assert.deepEqual([delegated.at(-1).reason.failure.code, delegated.at(-1).reason.failure.status], ['INVALID_REQUEST', 400])
  const name = 'subagent_fork'
  const args = { content: name + ' fixture', artifacts: { goal: '# Goal' } }
  const parameters = {
    type: 'object', properties: {
      content: { type: 'string', description: 'Host parameter guidance. '.repeat(20) + name },
      artifacts: {
        type: 'object', patternProperties: { '^[a-z][a-z0-9_-]*$': { type: 'string' } },
        additionalProperties: false,
      },
    },
    required: ['content'], additionalProperties: false,
  }
  response = delta('```doubao-tool\n' + JSON.stringify({ name, arguments: args }) + '\n```', 'answer')
  const chunks = await Array.fromAsync(prepared.stream({ ...request, tools: [{ name, parameters }] }))
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  assert.ok(sentPrompt.includes(JSON.stringify(parameters)))
  const call = chunks.find(chunk => chunk.type === 'tool-call-delta')
  assert.equal(call.name, name)
  assert.deepEqual(JSON.parse(call.argumentsDelta), args)
  response = delta('```doubao-tool\n' + JSON.stringify({
    name: 'subagent_fork', arguments: { content: 'bad', artifacts: { 'Bad Key': 'x' } },
  }) + '\n```', 'answer')
  const rejectedPattern = await Array.fromAsync(prepared.stream({
    ...request, tools: [{ name, parameters }],
  }))
  assert.equal(rejectedPattern.at(-1).reason.kind, 'error')
  assert.equal(rejectedPattern.some(chunk => chunk.type === 'tool-call-delta'), false)
  response = readResponse

  const revised = { user_type: 2, content_block: [{ block_id: 'answer', block_type: 10000, content: { text_block: { text: 'Done.' } } }] }
  for (const terminal of [
    'event: SSE_REPLY_END\ndata: {"end_type":3,"error_code":710010702}\n\n',
    'event: STREAM_CHUNK\ndata: {"is_deleted":true,"block_id":""}\n\ndata: [DONE]\n\n',
    'event: FULL_MSG_NOTIFY\ndata: ' + JSON.stringify({ message: revised }) + '\n\ndata: [DONE]\n\n',
  ]) {
    end = terminal
    const failed = await Array.fromAsync(prepared.stream(request))
    assert.equal(failed.at(-1).reason.kind, 'error')
    assert.equal(failed.some(chunk => chunk.type === 'tool-call-delta'), false)
  }
})

test('Harness instances keep each chat owner across reload even without a cloud cursor', async t => {
  const dir = scratch(t, 'doubao-chat-')
  const sent = []
  async function chat(id, sessionId, conversations) {
    const adapter = createDoubaoAdapter({
      conversations,
      getAccount: () => ({ id, session }),
      getModels: () => parseModels(menu(item)).map(model => ({ ...model, enabled: true })),
      createClient: () => ({ async *streamWorkChat() {
        sent.push(id)
        yield { text: 'hello', done: true }
      } }),
    })
    const prepared = await adapter.prepareCall(DOUBAO_PROVIDER_ID, 'work:chat')
    const chunks = await Array.fromAsync(prepared.stream({ sessionId, messages: [{ role: 'user', content: 'hello' }] }))
    return chunks.at(-1).reason
  }
  const first = new FileConversationStore(dir)
  const second = new FileConversationStore(dir)
  assert.equal((await chat('first', 'chat', first)).kind, 'stop')
  assert.equal((await chat('second', 'chat', second)).failure?.code, 'HISTORY_TRANSFER_REQUIRED')
  assert.equal((await chat('second', 'other', second)).kind, 'stop')
  const reopened = new FileConversationStore(dir)
  assert.equal(reopened.getActiveAccountId('chat'), 'first')
  assert.equal(reopened.getActiveAccountId('other'), 'second')
  assert.deepEqual(sent, ['first', 'second'])
})

test('prepared calls bind the selection mode and keep working on the selected account', async t => {
  const sent = []
  t.mock.method(doubaoWork, 'createClient', account => ({
    listModels: async () => parseModels(menu(account.identity.userId === '1' ? { ...item, model_item_key: 'other' } : item)),
    async *streamWorkChat(_, options) {
      sent.push([account.id, options.model.id])
      yield { text: 'ok', done: true }
    },
  }))
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'doubao-test-'))
  doubaoWork.initialize(dir, true)
  t.after(async () => {
    await doubaoWork.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { id } = await doubaoWork.store.saveSession(session, { userId: '1' }, 'test', 'browser')
  const second = (await doubaoWork.store.saveSession(session, { userId: '2' }, 'second', 'browser')).id
  const adapter = createDoubaoWorkAdapter(() => undefined, new MemoryConversationStore())
  const run = async call => (await Array.fromAsync(call.stream({ messages: [{ role: 'user', content: 'hello' }] }))).at(-1).reason
  await doubaoWork.selectAccount(second, 'work:chat')
  await doubaoWork.selectAccount(id)
  await doubaoWork.selectAccount('')
  const auto = await adapter.prepareCall(DOUBAO_PROVIDER_ID, 'work:chat')
  await doubaoWork.selectAccount(id)
  assert.equal((await run(auto)).failure?.code, 'ACCOUNT_CHANGED')
  await assert.rejects(adapter.prepareCall(DOUBAO_PROVIDER_ID, 'work:chat'), { code: 'UNKNOWN_MODEL' })
  assert.deepEqual(sent, [])
  await doubaoWork.selectAccount(second)
  const manual = await adapter.prepareCall(DOUBAO_PROVIDER_ID, 'work:chat')
  assert.equal((await run(manual)).kind, 'stop')
  await doubaoWork.selectAccount('')
  assert.equal((await run(manual)).failure?.code, 'ACCOUNT_CHANGED')
  assert.deepEqual(sent, [[second, 'work:chat']])
})

test('stop sequences cut off tools and replay only visible history on the next turn', async () => {
  const model = { ...parseModels(menu(item))[0], enabled: true, tools: true }
  const read = [{ name: 'read', parameters: { type: 'object' } }]
  const requests = []
  let parts = ['OK<EN', 'D>later\n```doubao-tool\n{"name":"read","arguments":{"path":"a.txt"}}\n```']
  const adapter = createDoubaoAdapter({
    getAccount: () => ({ id: 'stop-account', session }),
    getModels: () => [model],
    createClient: () => ({ async *streamWorkChat(prompt, options) {
      requests.push({ prompt, clearContext: options.clearContext })
      yield { conversation: { conversationId: 'thread', messageIndex: requests.length * 2 } }
      for (const text of parts) yield { text }
      yield { done: true }
    } }),
  })
  const prepared = await adapter.prepareCall(DOUBAO_PROVIDER_ID, model.id)
  const messages = [{ role: 'user', content: 'go' }]
  const run = async expected => {
    const chunks = await Array.fromAsync(prepared.stream({ sessionId: 'stop', messages, tools: read, stop: ['<END>'] }))
    assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), expected)
    assert.equal(chunks.some(chunk => chunk.type === 'tool-call-delta'), false)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  }
  await run('OK')
  messages.push({ role: 'assistant', content: 'OK' }, { role: 'user', content: 'next' })
  parts = ['same<END>hidden']
  await run('same')
  assert.equal(requests[1].clearContext, true)
  assert.match(requests[1].prompt, /\[assistant\] OK/)
  assert.doesNotMatch(requests[1].prompt, /later/)
  parts = ['prefix<EN', 'X<EN']
  await run('prefix<ENX<EN')
  parts = ['done\n```doubao-tool\n{"name":"read"<END>}\n```']
  await run('done\n')
  assert.equal(requests.length, 4)
})

test('tool replay pairs duplicate call ids by message order', () => {
  const tool = { name: 'read', parameters: { type: 'object' } }
  const prompt = buildWorkPrompt({ model: 'work:chat', messages: [
    { role: 'assistant', content: [{ type: 'tool-call', id: 'same-id', name: 'read', arguments: '{"path":"a.txt"}' }] },
    { role: 'tool', toolCallId: 'same-id', content: 'alpha' },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'same-id', name: 'read', arguments: '{"path":"b.txt"}' }] },
    { role: 'tool', toolCallId: 'same-id', content: 'beta' },
  ] }, [{ type: 'function', function: tool }])
  const pairs = [...prompt.matchAll(/\[tool result\]\n(.+)\noutput:\n(.+)/g)]
  assert.deepEqual(pairs.map(([, call, output]) => [JSON.parse(call).arguments.path, output]), [
    ['a.txt', 'alpha'], ['b.txt', 'beta'],
  ])
})

test('Harness continues a matching thread and replays a changed one', async t => {
  const dir = scratch(t, 'doubao-continue-')
  const calls = []
  const model = { ...parseModels(menu(item))[0], enabled: true }
  const read = [{ name: 'read', parameters: { type: 'object' } }]
  const write = [{ name: 'write', parameters: { type: 'object' } }]
  const adapter = createDoubaoAdapter({
    conversations: new FileConversationStore(dir),
    getAccount: () => ({ id: 'test', session }),
    getModels: () => [model],
    createClient: () => ({ async *streamWorkChat(prompt, options) {
      calls.push({ prompt, conversation: options.conversation, clearContext: options.clearContext })
      const index = calls.length
      yield { conversation: { conversationId: 'thread-1', requestMode: 'chat', messageIndex: index * 2 }, text: `answer ${index}`, done: true }
    } }),
  })
  const prepared = await adapter.prepareCall(DOUBAO_PROVIDER_ID, model.id)
  const first = await Array.fromAsync(prepared.stream({ sessionId: 'session-1', model: model.id, messages: [{ role: 'user', content: 'hello' }], tools: read }))
  assert.equal(first.at(-1).reason.kind, 'stop')
  assert.equal(calls[0].conversation, undefined)
  const second = await Array.fromAsync(prepared.stream({ sessionId: 'session-1', model: model.id, messages: [
    { role: 'user', content: 'hello' }, { role: 'assistant', content: 'answer 1' }, { role: 'user', content: 'follow up' },
  ], tools: read }))
  assert.equal(second.at(-1).reason.kind, 'stop')
  assert.equal(calls[1].conversation?.conversationId, 'thread-1')
  assert.equal(calls[1].clearContext, false)
  assert.match(calls[1].prompt, /follow up/)
  assert.doesNotMatch(calls[1].prompt, /hello/)
  const third = await Array.fromAsync(prepared.stream({ sessionId: 'session-1', model: model.id, messages: [
    { role: 'user', content: 'hello' }, { role: 'assistant', content: 'answer 1' }, { role: 'user', content: 'follow up' },
    { role: 'assistant', content: 'answer 2' }, { role: 'user', content: 'changed tools' },
  ], tools: write }))
  assert.equal(third.at(-1).reason.kind, 'stop')
  assert.equal(calls[2].clearContext, true)
  assert.match(calls[2].prompt, /hello/)
  assert.match(calls[2].prompt, /follow up/)
})

test('Harness refuses a second turn on the same session while one is running', async t => {
  const dir = scratch(t, 'doubao-busy-')
  const model = { ...parseModels(menu(item))[0], enabled: true }
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let calls = 0
  const adapter = createDoubaoAdapter({
    conversations: new FileConversationStore(dir),
    getAccount: () => ({ id: 'test', session }),
    getModels: () => [model],
    createClient: () => ({ async *streamWorkChat() {
      calls += 1
      started.resolve()
      await release.promise
      yield { conversation: { conversationId: 'thread-busy', requestMode: 'chat', messageIndex: 2 }, text: 'answer', done: true }
    } }),
  })
  const prepared = await adapter.prepareCall(DOUBAO_PROVIDER_ID, model.id)
  const first = Array.fromAsync(prepared.stream({ sessionId: 'busy-session', model: model.id, messages: [{ role: 'user', content: 'hello' }] }))
  await started.promise
  const second = await Array.fromAsync(prepared.stream({ sessionId: 'busy-session', model: model.id, messages: [{ role: 'user', content: 'hello' }] }))
  assert.equal(second.at(-1).reason.kind, 'error')
  assert.equal(second.at(-1).reason.failure.code, 'CONVERSATION_BUSY')
  assert.equal(calls, 1)
  release.resolve()
  const chunks = await first
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

function automaticService() {
  const service = new DoubaoWorkService()
  service.store = Object.assign(Object.create(DockStore.prototype), {
    data: {
      accounts: ['A', 'B'].map(id => ({ id, label: 'Account ' + id, session: { cookie: '' } })),
      automatic: true, activeAccountId: 'A', modelProfiles: {}, quota: {}, checkins: {}, checkinChecks: {},
    },
    recoveryAccounts: [],
    reload() {},
  })
  return service
}

test('automatic requests use the selected effort and each account’s own context limit', async () => {
  const service = automaticService()
  const { data } = service.store
  const base = { ...parseModels(menu(item))[0], enabled: true }
  const sent = []
  const adapter = createDoubaoAdapter({
    getAccount: () => service.getAccount(),
    getModels: id => service.getModels(id),
    isAutomatic: () => service.isAutomatic(),
    routeRequest: (...args) => service.routeRequest(...args),
    createClient: ({ id }) => ({ async *streamWorkChat(_, options) {
      sent.push([id, options.reasoningEffort])
      yield { text: 'ok', done: true }
    } }),
  })
  const run = async (reasoningEffort, content = 'hi') => {
    const call = await adapter.prepareCall(DOUBAO_PROVIDER_ID, base.id)
    const chunks = await Array.fromAsync(call.stream({ messages: [{ role: 'user', content }], reasoningEffort }))
    return chunks.at(-1).reason
  }
  data.modelProfiles.A = [{ ...base, contextWindow: 8192 }]
  data.modelProfiles.B = [{ ...base, contextWindow: 128000 }]
  const failure = await run('high')
  assert.deepEqual(sent, [])
  assert.equal(failure.failure?.code, 'UNKNOWN_MODEL')
  Object.assign(data.modelProfiles.B[0], { reasoning: true, thinking: 'enabled', thinkingLevels: ['high'] })
  assert.equal((await run('high')).kind, 'stop')
  Object.assign(data.modelProfiles.A[0], { reasoning: true, thinking: 'enabled', thinkingLevels: ['low'] })
  for (const active of ['A', 'B']) {
    data.activeAccountId = active
    const [model] = await adapter.listModels(DOUBAO_PROVIDER_ID)
    assert.equal(model.context.contextWindow, 128000)
    assert.deepEqual(model.reasoning.efforts.map(row => row.id), ['low', 'high'])
    assert.equal((await run(undefined, 'x'.repeat(40000))).kind, 'stop')
  }
  assert.equal((await run('low')).kind, 'stop')
  assert.deepEqual(sent, [['B', '5'], ['B', '5'], ['B', '5'], ['A', '3']])
})

test('preview and new requests skip the last expired pack even with a remaining five-hour limit', t => {
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  const service = automaticService()
  const model = { ...parseModels(menu(item))[0], enabled: true }
  const data = service.store.data
  const quota = end_time => parseQuota({ data: {
    groups: [{ category: 3, items: [{ remaining_amount: 10, end_time }] }],
    window_limit_section: { window_limit_groups: [{ window_limits: [{ window_type: 1, remaining_amount: 12 }] }] },
  } })
  data.modelProfiles = { A: [model], B: [model] }
  data.quota = { A: quota(start + 1000), B: quota(start + 2000) }
  const preview = () => service.composerAccounts(model.id).find(row => row.active).id
  assert.equal(preview(), 'A')
  now += 1000
  assert.equal(service.routeRequest(model).account.id, 'B')
  assert.equal(preview(), 'B')
  assert.equal(service.routeRequest(model, 'A').account.id, 'A')
})
