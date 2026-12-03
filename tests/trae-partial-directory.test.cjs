const test = require('node:test')
const assert = require('node:assert/strict')

require('./ts-loader.cjs')

const { mergeTraeDirectory, collectTraeSoloModels } = require('../src/trae-upstream.ts')

function row(id, { dev, max, out = 32000 } = {}) {
  return {
    config_name: id,
    display_config: { display_name: id, multimodal: false },
    context_window_tokens: { dev, ...max === undefined ? {} : { max } },
    model_detail_list: [{ max_tokens: out, prompt_max_tokens: dev - out }],
  }
}

/** One directory answer, collected the way `fetchModels` collects them. */
function read(...answers) {
  const byId = new Map()
  for (const [directoryFunction, rows] of answers) collectTraeSoloModels(rows, directoryFunction, byId)
  return [...byId.values()]
}

test('the surviving answer does not narrow a model the failed one described wider', () => {
  // Measured shape: solo_work_remote states the default window, solo_agent_remote
  // is the answer that states the Max tier.
  const earlier = read(
    ['solo_work_remote', [row('Doubao-Seed-2.1-Pro', { dev: 256000, out: 32000 })]],
    ['solo_agent_remote', [row('Doubao-Seed-2.1-Pro', { dev: 256000, max: 1000000, out: 16000 })]],
  )
  const later = read(['solo_work_remote', [row('Doubao-Seed-2.1-Pro', { dev: 256000, out: 32000 })]])

  const [model] = mergeTraeDirectory(earlier, later, ['solo_agent_remote'])
  assert.equal(model.maxContextWindow, 1000000,
    'the Max tier stated by the missing function survives the partial read')
  assert.equal(model.contextWindow, 256000, 'and the default window is unchanged')
  assert.equal(model.maxTokens, 32000, 'the default tier keeps the budget of the function that serves it')
  assert.equal(model.variants.length, 2, 'both answers are kept, so the next complete read can still pick')
})

/**
 * A 200 that carries no list is a failed answer, not an empty one.
 *
 * The upstream sends its own error envelope with a 200 often enough. Reading that
 * as "this function lists nothing" made the whole read look complete, which then
 * replaced the roster and dropped every model only that function lists - the same
 * 404 the partial flag exists to prevent, with a different trigger.
 */
test('a directory answer with no list counts as a failed function', async () => {
  const { TraeSoloUpstreamClient } = require('../src/trae-upstream.ts')
  const client = new TraeSoloUpstreamClient({
    credential: async () => ({ accessToken: 'fixture', edition: 'cn', host: '' }),
    identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
    fetchImpl: async (url, init) => {
      const target = String(url)
      const body = JSON.parse(String(init?.body ?? '{}'))
      if (target.includes('/model')) return Response.json({ data: { list: [{
        function: 'solo_agent', models: [{ name: 'kept', display_name: 'Kept', config_source: 1 }],
      }] } })
      if (body.function === 'chat_v3') {
        // A 200 whose body is an error envelope - no `config_info_list` at all.
        return new Response(JSON.stringify({ code: 401, message: 'not authenticated' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ config_info_list: [row('kept', { dev: 200000 })] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const answer = await client.fetchModels()
  assert.equal(answer.partial, true, 'the function that answered with an envelope is a failure, not an empty roster')
  assert.deepEqual(answer.failedFunctions, ['chat_v3'])
  assert.deepEqual(answer.models.map((model) => model.id), ['kept'], 'and the models that did arrive are still published')
})

test('the current model directory controls membership, names and order', async () => {
  const { TraeSoloUpstreamClient } = require('../src/trae-upstream.ts')
  const client = new TraeSoloUpstreamClient({
    credential: async () => ({ accessToken: 'fixture', edition: 'cn', host: '' }),
    identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
    fetchImpl: async (url, init) => {
      if (String(url).includes('/models?')) return Response.json({ data: { list: [
        { function: 'chat_v3', models: [{ name: 'retired', config_source: 1 }] },
        { function: 'solo_agent', models: [
          { name: 'new', display_name: 'New model', config_source: 1, multimodal: true,
            reasoning_effort_config: { options: ['light', 'high', 'extra_high'], default_level: 'high' } },
          { name: 'current', display_name: 'Current model', config_source: 1, status: false },
          { name: 'current', display_name: 'Duplicate', config_source: 1 },
          { name: 'remote-only', display_name: 'Remote only', config_source: 1,
            context_window_tokens: { dev: 300000, max: 1000000 } },
          { name: 'custom', display_name: 'Custom', config_source: 3 },
        ] },
      ] } })
      const name = JSON.parse(init.body).function
      return Response.json({ config_info_list: name === 'solo_agent'
        ? [row('new', { dev: 256000 })]
        : [row('retired', { dev: 128000 }), row('current', { dev: 200000 })],
      })
    },
  })
  const { models } = await client.fetchModels()
  assert.deepEqual(models.map(model => [model.id, model.name]), [
    ['new', 'New model'], ['current', 'Current model'], ['remote-only', 'Remote only'],
  ])
  assert.equal(models[0].contextWindow, 256000)
  assert.equal(models[0].function, 'solo_agent')
  assert.equal(models[0].supportsImages, true)
  assert.deepEqual(models[0].reasoning, { supported: ['low', 'high', 'xhigh'], defaultEffort: 'high' })
  assert.equal(models[2].contextWindow, 300000)
  assert.equal(models[2].maxContextWindow, 1000000)
  assert.deepEqual(models[2].variants, [{ function: 'solo_agent', contextWindow: 300000, maxContextWindow: 1000000 }])
})

test('an unavailable current directory fails the read instead of publishing old detail rows', async () => {
  const { TraeSoloUpstreamClient } = require('../src/trae-upstream.ts')
  for (const unavailable of [() => new Response('', { status: 503 }), () => Response.json({ data: { list: [] } })]) {
    const client = new TraeSoloUpstreamClient({
      credential: async () => ({ accessToken: 'fixture', edition: 'cn', host: '' }),
      identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
      fetchImpl: async url => String(url).includes('/models?')
        ? unavailable()
        : Response.json({ config_info_list: [row('retired', { dev: 128000 })] }),
    })
    await assert.rejects(client.fetchModels(), /Trae.*(HTTP 503|no models)/)
  }
})

test('current model windows survive missing or incomplete serving details', async () => {
  const { TraeSoloUpstreamClient, traeVariantFor } = require('../src/trae-upstream.ts')
  for (const [details, failed, expectedWindow, expectedMax, expectedFunction] of [
    [[], false, 300000, 1000000, 'solo_agent'],
    [[], true, 300000, 1000000, 'solo_agent'],
    [[['solo_agent', row('remote-only')]], false, 300000, 1000000, 'solo_agent'],
    [[['solo_agent', row('remote-only', { dev: 200000 })]], false, 200000, 1000000, 'solo_agent'],
    [[['solo_agent', row('remote-only', { dev: 200000, max: 500000 })]], false, 200000, 500000, 'solo_agent'],
    [[['solo_work_remote', row('remote-only', { dev: 256000, max: 600000 })]], false, 256000, 600000, 'solo_work_remote'],
    [[['solo_work_remote', row('remote-only')]], false, undefined, undefined, 'solo_work_remote'],
  ]) {
    const client = new TraeSoloUpstreamClient({
      credential: async () => ({ accessToken: 'fixture', edition: 'cn', host: '' }),
      identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
      fetchImpl: async (url, init) => String(url).includes('/models?')
        ? Response.json({ data: { list: [{ function: 'solo_agent', models: [{
          name: 'remote-only', config_source: 1, context_window_tokens: { dev: 300000, max: 1000000 },
        }] }] } })
        : failed ? new Response('', { status: 503 }) : Response.json({
          config_info_list: details.filter(([name]) => name === JSON.parse(init.body).function).map(([, detail]) => detail),
        }),
    })
    const read = await client.fetchModels()
    assert.deepEqual(read.models.map(model => model.id), ['remote-only'])
    const model = read.models[0]
    assert.equal(model.contextWindow, expectedWindow)
    assert.equal(model.maxContextWindow, expectedMax)
    const serving = traeVariantFor(model, expectedWindow)
    assert.equal(serving.function, expectedFunction)
    assert.equal(serving.contextWindow, expectedWindow)
    assert.equal(serving.maxContextWindow, expectedMax)
    if (details.length > 0) assert.equal(serving.maxTokens, 32000)
    assert.equal(read.partial, failed)
  }
})

test('remote features provide current rates and required memberships', async () => {
  const { TraeSoloUpstreamClient } = require('../src/trae-upstream.ts')
  const client = new TraeSoloUpstreamClient({
    credential: async () => ({ accessToken: 'fixture', edition: 'cn', host: '' }),
    identity: async () => ({ machineId: 'm', deviceId: 'd', platform: 'win32' }),
    fetchImpl: async url => String(url).includes('/models?')
      ? Response.json({ data: { list: [{ function: 'solo_agent', models: [
        { name: 'qwen3.8-flash', config_source: 1, features: JSON.stringify({
          consumption_rate: { enable: true, data: { rate: 0.08 } },
          access: { data: { identity_list: [0, 5, 1, 2, 3, 100] } },
        }) },
        { name: 'free', config_source: 1, features: JSON.stringify({
          consumption_rate: { enable: true, data: { rate: 0 } },
        }) },
        { name: 'member', config_source: 1, features: JSON.stringify({
          access: { data: { identity_list: [5, 1, 2, 3, 100] } },
        }) },
        { name: 'pro', config_source: 1, features: JSON.stringify({
          access: { enable: true, data: { identity_list: [4, 1, 2, 3] } },
        }) },
        { name: 'unpriced', config_source: 1, features: JSON.stringify({
          consumption_rate: { enable: false, data: { rate: 0.7 } },
        }) },
      ] }] } })
      : Response.json({ config_info_list: [{
        ...row('qwen3.8-flash', { dev: 300000 }),
        display_contact_config: JSON.stringify({ consumption_rate: { enable: true, data: { rate: 0.5 } } }),
      }] }),
  })
  const { models } = await client.fetchModels()
  assert.equal(models[0].creditMultiplier, 0.08, 'the current rate wins over older serving details')
  assert.equal(models[0].requiredPlans, undefined)
  assert.equal(models[1].creditMultiplier, 0, 'zero is the advertised free rate')
  assert.deepEqual(models[2].requiredPlans, ['Lite', 'Pro', 'Pro+', 'Ultra', 'Express'])
  assert.deepEqual(models[3].requiredPlans, ['Pro', 'Pro+', 'Ultra'])
  assert.equal(models[4].creditMultiplier, undefined)
})
