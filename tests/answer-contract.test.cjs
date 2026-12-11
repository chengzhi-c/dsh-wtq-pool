const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// This half of the plugin ships from TypeScript sources, so the checks load them
// the way every other test in this tree does.
require('./ts-loader.cjs')

const { WorkBuddyAccountPool } = require('../src/accounts.ts')
const { createWorkBuddyShim } = require('../src/shim.ts')
const { createQoderGateway } = require('../src/qoder-gateway.ts')
const { createTraeGateway } = require('../src/trae-gateway.ts')

const QUIET = { info() {}, warn() {}, error() {} }

/** A sign-in file the pool reads, far from expiry so no refresh is spent. */
function makeSignInDir(prefix, index, domain = 'www.codebuddy.cn', expiresAt = Date.now() + 3_600_000) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), `wtq-${prefix}-`))
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), JSON.stringify({
    auth: {
      accessToken: `t-${prefix}-${index}`,
      refreshToken: `r-${prefix}-${index}`,
      expiresAt,
      domain,
    },
    account: { uin: `u-${prefix}-${index}`, nickname: `${prefix}-${index}` },
  }))
  return dir
}

function signInDir(prefix) {
  return makeSignInDir(prefix, 0)
}

function signInDirs(prefix, count) {
  return Array.from({ length: count }, (_, index) => makeSignInDir(prefix, index))
}

/** A WorkBuddy gateway whose upstream is the given chat behaviour. */
async function workbuddyShim({ client, models, model = 'hy3' }) {
  const dir = signInDir('answer')
  const pool = new WorkBuddyAccountPool({ authDirs: [dir], cooldownMs: 60_000, client })
  await pool.scan()
  const shim = createWorkBuddyShim({
    pool, region: 'cn', client, logger: QUIET,
    catalog: { visible: () => models.map((id) => ({ id })), current: () => models.map((id) => ({ id })) },
  })
  await shim.ready
  return {
    pool,
    base: shim.baseUrl(),
    async turn(body = {}) {
      const answer = await fetch(shim.baseUrl() + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...body }),
      })
      return { status: answer.status, type: answer.headers.get('content-type'), text: await answer.text() }
    },
    async close() {
      await shim.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** A WorkBuddy gateway built from several sign-in files. */
async function workbuddyShimFromDirs({ client, models, dirs, region = 'cn', model = 'hy3' }) {
  const pool = new WorkBuddyAccountPool({ authDirs: dirs, cooldownMs: 60_000, client })
  await pool.scan()
  const shim = createWorkBuddyShim({
    pool, region, client, logger: QUIET,
    catalog: { visible: () => models.map((id) => ({ id })), current: () => models.map((id) => ({ id })) },
  })
  await shim.ready
  return {
    pool,
    async turn(body = {}) {
      const answer = await fetch(shim.baseUrl() + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...body }),
      })
      return { status: answer.status, type: answer.headers.get('content-type'), text: await answer.text() }
    },
    close: () => shim.close(),
  }
}

test('a 200 with an empty body is answered as an upstream failure, not an empty turn', async () => {
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    chatStream: async () => ({
      ok: true,
      response: new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    }),
  }
  const shim = await workbuddyShim({ client, models: ['hy3'] })
  try {
    const answer = await shim.turn()
    assert.equal(answer.status, 502, 'a body that never started is not a 200')
    assert.match(answer.text, /empty answer stream/)
  } finally {
    await shim.close()
  }
})

test('a stream that ends without [DONE] still carries a finish chunk', async () => {
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    chatStream: async () => ({
      ok: true,
      response: new Response('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      }),
    }),
  }
  const shim = await workbuddyShim({ client, models: ['hy3'] })
  try {
    const answer = await shim.turn()
    assert.equal(answer.status, 200)
    assert.match(answer.text, /"finish_reason":"stop"/, 'a truncated stream must end with a finish chunk')
    assert.ok(answer.text.includes('data: [DONE]'), 'and with the terminator')
    assert.doesNotThrow(() => JSON.parse(answer.text.slice(6, answer.text.indexOf('\n\n'))),
      'the unterminated upstream answer and the synthetic finish must remain separate SSE frames')
  } finally {
    await shim.close()
  }
})

test('a 200 session envelope refreshes the token before holding the account', async () => {
  let calls = 0
  let refreshes = 0
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    refreshToken: async () => {
      refreshes += 1
      return { accessToken: 'renewed-token', expiresInSec: 3600 }
    },
    chatStream: async () => {
      calls += 1
      if (calls === 1) {
        return {
          ok: true,
          response: new Response(JSON.stringify({ code: 12153, msg: 'Offline user session not found' }), {
            status: 200, headers: { 'content-type': 'application/json' },
          }),
        }
      }
      return {
        ok: true,
        response: new Response('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        }),
      }
    },
  }
  const shim = await workbuddyShim({ client, models: ['hy3'] })
  try {
    const answer = await shim.turn()
    assert.equal(answer.status, 200, 'the renewed token serves the retry')
    assert.equal(refreshes, 1, 'the envelope takes the same refresh path as a 401')
    assert.equal(calls, 2, 'and the retry rides the renewed token')
    const [account] = shim.pool.list()
    assert.equal(shim.pool.activeHold(account.id), null, 'a sign-in the refresh saved is not held')
  } finally {
    await shim.close()
  }
})

test('a 200 carrying a refusal envelope keeps the refusal and the status honest', async () => {
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    chatStream: async () => ({
      ok: true,
      response: new Response(JSON.stringify({ code: 11128, msg: 'Illegal API invocation from an unapproved channel' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    }),
  }
  const shim = await workbuddyShim({ client, models: ['hy3'] })
  try {
    const answer = await shim.turn()
    assert.equal(answer.status, 400, 'the prompt screen is the request fault, not a server fault')
    assert.match(answer.text, /11128/)
    assert.match(answer.text, /Trae|Qoder|international/)
    assert.doesNotMatch(answer.text, /unapproved channel/, 'the vendor tips are not what the user reads')
  } finally {
    await shim.close()
  }
})

test('a real stream is still relayed byte for byte after the head is peeked', async () => {
  const frames = [
    ': heartbeat\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ]
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    chatStream: async () => ({
      ok: true,
      response: new Response(frames.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    }),
  }
  const shim = await workbuddyShim({ client, models: ['hy3'] })
  try {
    const models = await fetch(shim.base + '/v1/models?probe=1')
    assert.equal(models.status, 200)
    assert.deepEqual((await models.json()).data.map(row => row.id), ['hy3'])
    const answer = await shim.turn({ stream: false })
    assert.equal(answer.type, 'text/event-stream')
    assert.equal(answer.status, 200)
    assert.equal(answer.text, frames.join(''), 'the peeked bytes are put back in front of the rest')
  } finally {
    await shim.close()
  }
})

test('a Qoder request the envelope rejects names the reason it was rejected', async () => {
  const row = { key: 'qmodel', display_name: 'Qwen3-Max', is_vl: false, context_config: { a: { token_count: 200_000 } } }
  const gateway = createQoderGateway({
    region: 'cn', port: 0, logger: QUIET,
    credentials: async () => [{ userID: 'u1', token: 't1' }],
    fetchImpl: async (url) => {
      if (String(url).includes('/algo/api/v2/model/list')) {
        return new Response(JSON.stringify({ chat: [row] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error('the envelope should have refused this request before any upstream call')
    },
  })
  await gateway.ready
  try {
    const answer = await fetch(gateway.baseUrl() + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ model: 'qmodel', messages: [{ role: 'user', content: 'hi' }, { role: 'tool', content: 'out' }] }),
    })
    assert.equal(answer.status, 400)
    const text = await answer.text()
    assert.match(text, /tool_call_id/, 'the message names the missing link')
    assert.doesNotMatch(text, /invalid JSON request/)
  } finally { await gateway.close() }
})

test('a Trae 4001 that arrives inside the stream still hands the turn over', async () => {
  const credential = { accessToken: 't', userId: 'u', host: '', edition: 'cn', source: 'desktop', expiresAtMs: Date.now() + 3_600_000 }
  const row = (id, dev, out = 32_000) => ({
    config_name: id,
    display_config: { display_name: id, multimodal: false },
    context_window_tokens: { dev },
    model_detail_list: [{ max_tokens: out, prompt_max_tokens: dev - out }],
  })
  const attempts = []
  const gateway = createTraeGateway({
    port: 0, logger: QUIET,
    credentials: async () => [credential],
    identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
    fetchImpl: async (url, init) => {
      const target = String(url)
      if (target.includes('get_detail_param')) {
        const name = JSON.parse(String(init?.body ?? '{}')).function
        if (name === 'solo_work_remote') return new Response(JSON.stringify({ config_info_list: [row('contested', 128_000)] }), { status: 200, headers: { 'content-type': 'application/json' } })
        if (name === 'solo_agent_remote') return new Response(JSON.stringify({ config_info_list: [row('contested', 256_000, 16_000)] }), { status: 200, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ config_info_list: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target.includes('/model')) return Response.json({ data: { list: [{ function: 'solo_agent', models: [{ name: 'contested', config_source: 1 }] }] } })
      const body = JSON.parse(String(init?.body ?? '{}'))
      attempts.push(body.function)
      if (body.function === 'solo_agent_remote') {
        return new Response('event: error\ndata: {"code":4001,"message":"config not found"}\n\n', {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        })
      }
      return new Response('event: output\ndata: {"response":"served"}\n\nevent: done\ndata: {}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  await gateway.ready
  try {
    const answer = await fetch(gateway.baseUrl() + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ model: 'contested', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(answer.status, 200, 'the other answer serves the turn')
    assert.deepEqual(attempts, ['solo_agent_remote', 'solo_work_remote'])
  } finally { await gateway.close() }
})

test('a 5xx rotates to the next account', async () => {
  const dirs = signInDirs('server', 2)
  const calls = []
  const client = {
    prepareChatBody: (raw) => JSON.parse(raw),
    chatStream: async (credential) => {
      calls.push(credential.accessToken)
      if (calls.length === 1) {
        return { ok: false, kind: 'server', status: 500, message: 'upstream is down' }
      }
      return {
        ok: true,
        response: new Response('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}', {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        }),
      }
    },
  }
  const shim = await workbuddyShimFromDirs({ client, models: ['hy3'], dirs })
  try {
    const answer = await shim.turn()
    assert.equal(answer.status, 200, 'the healthy account must serve the turn')
    assert.equal(calls.length, 2, 'the failing account is tried once, then the next one')
    const failed = shim.pool.list().find((account) => account.credential.accessToken === calls[0])
    assert.ok(failed.cooldownUntilMs > Date.now(), 'the account that answered 5xx is cooling')
    assert.equal(failed.rateLimitHits, 0, 'a 5xx is not a rate-limit hit')
    assert.equal(failed.rateLimitStreak ?? 0, 0, 'and it does not stretch the next rate-limit window')
  } finally {
    await shim.close()
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})
