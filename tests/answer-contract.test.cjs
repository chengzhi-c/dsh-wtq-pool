const test = require('node:test')
const assert = require('node:assert/strict')
require('../tools/ts-loader.cjs')
const { WorkBuddyAccountPool } = require('../src/accounts.ts')
const { createWorkBuddyShim } = require('../src/shim.ts')
const { openTraeResponse, TRAE_FAILURE_KIND_HEADER } = require('../src/trae-shim.ts')
const { openQoderResponse, QODER_FAILURE_KIND_HEADER } = require('../src/qoder-shim.ts')
const { QoderUpstreamClient } = require('../src/qoder-client.ts')

const messages = [{ role: 'user', content: 'hi' }]
const rejected = { ok: false, status: 400, kind: 'client', message: '{"code":11133}' }
const limited = { ok: false, status: 429, kind: 'soft_rate', message: 'limited', retryAfter: 60 }
const plan = { ok: false, status: 400, kind: 'model_tier', message: '{"code":11158}' }

async function workbuddy(t, reply, accounts = ['A', 'B']) {
  const pool = new WorkBuddyAccountPool({ authDirs: [], distribution: 'round-robin' })
  pool.accounts = accounts.map(id => ({
    id, label: id, cooldownUntilMs: 0, modelCooldowns: {}, modelBlocks: {}, rateLimitHits: 0,
    credential: { uin: id, domain: 'codebuddy.cn', expiresAtMs: 0, accessToken: id },
  }))
  pool.scan = async () => pool.accounts
  const calls = []
  const shim = createWorkBuddyShim({
    pool, region: 'cn',
    catalog: { visible: () => [{ id: 'm', defaultThinkingLevel: 'high' }] },
    client: {
      prepareChatBody: raw => raw,
      async chatStream(credential, body) {
        const request = JSON.parse(body)
        assert.equal(request.model, 'm')
        calls.push([credential.accessToken, request.reasoning_effort])
        return reply?.(pool, calls.length) ?? {
          ok: true,
          response: new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
        }
      },
    },
  })
  t.after(() => shim.close())
  await shim.ready
  async function turn() {
    const response = await fetch(shim.baseUrl() + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages }),
    })
    return { status: response.status, text: await response.text(), wait: response.headers.get('retry-after') }
  }
  return { pool, calls, turn }
}

test('an account disabled as acquisition completes cannot start a turn', async t => {
  const { pool, calls, turn } = await workbuddy(t)
  const acquire = pool.acquire.bind(pool)
  pool.acquire = async (...args) => {
    const account = await acquire(...args)
    pool.applyConfig({ disabledAccountIds: ['A'] })
    return account
  }
  assert.equal((await turn()).status, 200)
  assert.deepEqual(calls, [['B', undefined]])
})

test('WorkBuddy retries a rejected effort on an account above its reserve', async t => {
  const { turn, calls } = await workbuddy(t, (pool, n) => {
    if (n === 1) {
      pool.applyConfig({ creditReserves: { A: 10 } })
      pool.setCreditBalance('A', 5)
      return rejected
    }
  })
  assert.equal((await turn()).status, 200)
  assert.deepEqual(calls, [['A', undefined], ['B', 'high']])
})

test('a replaced sign-in survives a stale refusal in a successful HTTP response', async t => {
  const { calls, turn } = await workbuddy(t, (pool, n) => {
    if (n === 1) {
      const account = pool.accounts[0]
      pool.accounts[0] = { ...account, credential: { ...account.credential, accessToken: 'renewed' } }
      return { ok: true, response: Response.json({ code: 12153 }) }
    }
  })
  assert.equal((await turn()).status, 200)
  assert.deepEqual(calls, [['A', undefined], ['renewed', undefined]])
})

test('mixed plan and rate limits keep the retry window on the next turn', async t => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { calls, turn } = await workbuddy(t, (_, n) => n === 1 ? limited : plan)
  const attempt = async () => {
    const { status, text, wait } = await turn()
    return { status, code: JSON.parse(text).error.code, wait }
  }
  const expected = { status: 503, code: 'accounts_unavailable', wait: '60' }
  assert.deepEqual([await attempt(), await attempt()], [expected, expected])
  assert.equal(calls.length, 2)
})

const eventStream = body => new Response(body, { headers: { 'content-type': 'text/event-stream' } })
const chunkedEventStream = (...chunks) => eventStream(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  },
}))

async function workbuddyAnswer(t, response) {
  const { turn } = await workbuddy(t, () => ({ ok: true, response }), ['A'])
  return turn()
}

test('a 200 with an empty body is answered as an upstream failure, not an empty turn', async t => {
  const answer = await workbuddyAnswer(t, eventStream(''))
  assert.equal(answer.status, 502, 'a body that never started is not a 200')
  assert.match(answer.text, /empty answer stream/)
})

const framesOf = text => text.split('\n\n')
  .filter(frame => frame.startsWith('data: {'))
  .map(frame => JSON.parse(frame.slice(6)))
const errorsOf = text => framesOf(text).filter(frame => frame.error !== undefined)
const finishReasonsOf = text => framesOf(text)
  .flatMap(frame => frame.choices ?? [])
  .map(choice => choice.finish_reason)
  .filter(reason => reason !== null && reason !== undefined)
const DONE = 'data: [DONE]\n\n'
const data = payload => 'data: ' + JSON.stringify(payload) + '\n\n'
const choice = (delta, finish_reason = null) => data({ choices: [{ index: 0, delta, finish_reason }] })
const relays = [
  ['Trae', openTraeResponse, TRAE_FAILURE_KIND_HEADER],
  ['Qoder', openQoderResponse, QODER_FAILURE_KIND_HEADER],
]

function checkEnd(text, reason, errors = 0) {
  assert.deepEqual(finishReasonsOf(text), [reason])
  assert.equal(errorsOf(text).length, errors)
  assert.equal(text.split(DONE).length, 2)
  assert.ok(text.endsWith(DONE))
}

for (const name of ['WorkBuddy', 'Qoder', 'Trae']) {
  const trae = name === 'Trae'
  const delta = fields => trae ? 'event: output\n' + data(fields) : choice(fields)
  const finish = reason => trae ? 'event: done\n' + data({ finish_reason: reason }) : choice({}, reason)
  const usage = trae ? 'event: token_usage\n' + data({ total_tokens: 104 }) : data({ choices: [], usage: { total_tokens: 104 } })
  const tool = delta({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"do' } }] })
  const turn = async (t, ...chunks) => {
    const response = chunkedEventStream(...chunks)
    if (name === 'WorkBuddy') return (await workbuddyAnswer(t, response)).text
    const open = trae ? openTraeResponse : openQoderResponse
    return (await open(response, 'model')).text()
  }

  test(name + ' only delivers complete tool calls and preserves usage', async t => {
    const missing = delta({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read', arguments: '' } }] })
    for (const [head, tail] of [[tool, finish('tool_calls') + usage + DONE], [tool, ''], [missing, DONE]]) {
      const text = await turn(t, head, tail)
      checkEnd(text, 'stop', 1)
      assert.ok(framesOf(text).every(frame => !frame.choices?.[0]?.delta?.tool_calls))
    }

    const rest = delta({ tool_calls: [{ index: 0, function: { arguments: 'c"}' } }] })
    const text = await turn(t, tool, rest, finish('stop'), usage, DONE)
    checkEnd(text, 'tool_calls')
    const calls = framesOf(text).flatMap(frame => frame.choices?.[0]?.delta?.tool_calls ?? [])
    assert.equal(calls[0].function.name, 'read')
    assert.equal(calls.map(call => call.function.arguments).join(''), '{"path":"doc"}')
    assert.deepEqual(framesOf(text).flatMap(frame => frame.usage?.total_tokens ?? []), [104])
  })

  test(name + ' reports a reasoning-only EOF and accepts a subsequent answer', async t => {
    const thinking = delta({ reasoning_content: 'thinking' })
    checkEnd(await turn(t, thinking), 'stop', 1)
    const text = await turn(t, thinking, delta(trae ? { response: 'hello' } : { content: 'hello' }), finish('stop'), finish('stop'), DONE)
    checkEnd(text, 'stop')
    const deltas = framesOf(text).map(frame => frame.choices?.[0]?.delta)
    assert.ok(deltas.some(d => d?.reasoning_content === 'thinking'))
    assert.ok(deltas.some(d => d?.content === 'hello'))
  })
}

for (const [name, open, header] of relays) {
  test(name + ' rotates empty responses and preserves terminal markers', async () => {
    for (const response of [new Response(null, { status: 204 }), eventStream(''), eventStream(': keepalive\n\n'), eventStream(' \r\n')]) {
      const answer = await open(response, 'model')
      assert.equal(answer.status, 502)
      assert.equal(answer.headers.get(header), 'empty_stream')
    }
    checkEnd(await (await open(eventStream(DONE), 'model')).text(), 'stop')
    checkEnd(await (await open(eventStream('data: {"choi'), 'model')).text(), 'stop', 1)
  })

  test(name + ' ends an open socket once without trailing usage', { timeout: 3500 }, async () => {
    const first = name === 'Trae'
      ? data({ response: 'hello' }) + 'event: done\n' + data({ finish_reason: 'stop' })
      : choice({ tool_calls: [{ index: 0, function: { name: 'read', arguments: '{' } }] }, 'tool_calls')
    let cancelled = 0
    const source = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(first)) },
      cancel() { cancelled++ },
    })
    const answer = await open(new Response(source), 'model')
    checkEnd(await answer.text(), 'stop', name === 'Trae' ? 0 : 1)
    assert.equal(cancelled, 1)
  })
}

test('Qoder rejects login failures alongside empty choices, finish or usage', async () => {
  const refusal = { code: 401, message: 'Login expired' }
  const terminal = { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
  for (const frame of [
    { ...refusal, ...terminal }, { ...refusal, choices: [], usage: { total_tokens: 0 } },
    { ...refusal, choices: [] }, { ...refusal, body: terminal }, { body: { ...refusal, ...terminal } },
  ]) {
    const answer = await openQoderResponse(eventStream(data(frame) + DONE), 'model')
    await answer.body.cancel()
    assert.equal(answer.status, 401)
    assert.equal(answer.headers.get(QODER_FAILURE_KIND_HEADER), 'authentication')
  }
})

const qoder = fetchImpl => new QoderUpstreamClient({
  region: 'cn', credential: async () => ({ userID: 'user', token: 'token' }), fetchImpl,
})

test('Qoder matches same-name legacy results in order, skipping explicit replies', async t => {
  t.mock.method(require('../src/qoder-upstream.ts'), 'encodeBody', plain => Buffer.from(plain))
  const messages = [
    { role: 'assistant', tool_calls: ['a', 'b', 'c'].map(id => ({ id, function: { name: 'read' } })) },
    { role: 'tool', tool_call_id: 'b' }, { role: 'function', name: 'read' }, { role: 'function', name: 'read' },
  ]
  let sent
  const client = qoder(async (_, init) => {
    sent = JSON.parse(init.body).messages
    return Response.json({}, { status: 400 })
  })
  await client.chatStream(JSON.stringify({ messages }), 'm')
  assert.deepEqual(sent.slice(1).map(message => message.tool_call_id), ['b', 'a', 'c'])
})
