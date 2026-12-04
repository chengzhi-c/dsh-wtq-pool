const assert = require('node:assert/strict')
const { test } = require('node:test')

require('./ts-loader.cjs')

const encoder = new TextEncoder()

test('queue and progress frames keep the downstream stream alive', async () => {
  const { bridgeTraeStream } = require('../src/trae-shim.ts')
  const { bridgeQoderStream } = require('../src/qoder-shim.ts')
  const cases = [
    ['trae', bridgeTraeStream,
      'event: request_wait_in_queue\ndata: {"position":2}\n\n'
      + 'event: progress_notice\ndata: {"state":"working"}\n\n'
      + 'event: output\ndata: {"response":"ok","finish_reason":"stop"}\n\n'],
    ['qoder', bridgeQoderStream,
      'data: {"foo":"bar"}\n\n'
      + 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'],
  ]
  for (const [name, bridge, wire] of cases) {
    const body = await new Response(bridge(new Response(wire).body, 'fixture-model')).text()
    assert.ok(body.includes(': keepalive'), `${name}: a silent wait must carry a keepalive comment`)
    assert.ok(body.includes('"content":"ok"'), `${name}: the real output still reaches the client`)
  }
})

test('an in-band stream error never carries a credential', async () => {
  const { bridgeTraeStream } = require('../src/trae-shim.ts')
  const { bridgeQoderStream } = require('../src/qoder-shim.ts')
  const secret = 'abcDEF123+/=ghiJKL456.mnoPQR789'

  for (const [name, bridge, opening] of [
    ['trae', bridgeTraeStream, 'event: output\ndata: {"response":"hello"}\n\n'],
    ['qoder', bridgeQoderStream, 'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\n\n'],
  ]) {
    let sent = false
    const source = new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(encoder.encode(opening))
          return
        }
        controller.error(new Error(`upstream said: X-Ide-Token ${secret}`))
      },
    })
    const failures = []
    const body = await new Response(
      bridge(source, 'fixture-model', { onFailure: (error) => failures.push(error) }),
    ).text()

    assert.ok(body.includes('"content":"hello"'), `${name}: the first content reaches the client before the failure`)
    assert.equal(body.includes(secret), false, `${name}: a credential leaked into the in-band error frame`)
    // A missing terminator left the caller with a stream only a timeout could
    // end, which is the whole shape of the bug.
    assert.match(body, /"error":\{"message":/, `${name}: the failure must be reported in-band`)
    assert.match(body, /"finish_reason"/, `${name}: a finish chunk is required`)
    assert.ok(body.includes('data: [DONE]'), `${name}: the terminator is required`)
    assert.equal(failures.length, 1, `${name}: the real failure must reach the caller`)
  }
})

test('a bridge that stops early releases its upstream reader', async () => {
  const { bridgeTraeStream } = require('../src/trae-shim.ts')
  const { bridgeQoderStream } = require('../src/qoder-shim.ts')

  for (const [name, bridge, opening] of [
    ['trae', bridgeTraeStream, 'event: output\ndata: {"response":"hello"}\n\n'],
    ['qoder', bridgeQoderStream, 'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\n\n'],
  ]) {
    for (const stop of ['hangup', 'oversized line']) {
      let released = false
      const source = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(opening))
          if (stop === 'oversized line') {
            // One line with no newline in it: the decoder's own guard throws,
            // which is a bridge failure rather than an upstream one.
            controller.enqueue(encoder.encode('data: ' + 'x'.repeat(65 * 1024 * 1024)))
          }
        },
        pull() { return new Promise(() => {}) },
        cancel() { released = true },
      })
      const reader = bridge(source, 'fixture-model', {}).getReader()
      await reader.read()
      if (stop === 'hangup') await reader.cancel()
      else {
        // Drain until the decoder gives up, so its cleanup path is the one
        // under test rather than the caller's.
        for (let i = 0; i < 8; i++) {
          const next = await reader.read().catch(() => ({ done: true }))
          if (next.done) break
        }
      }
      assert.equal(released, true, `${name}/${stop}: the upstream reader must be released`)
    }
  }
})

test('a peek that fails releases the upstream reader', async () => {
  const { openTraeResponse } = require('../src/trae-shim.ts')
  const { openQoderResponse } = require('../src/qoder-shim.ts')

  for (const [name, open] of [['trae', openTraeResponse], ['qoder', openQoderResponse]]) {
    // A line with no newline in it makes the decoder throw on its own guard.
    // That is the way a peek fails while the stream is still live, and so the
    // one where releasing the reader is the plugin's responsibility: a stream
    // the upstream already errored is destroyed, and cancelling it reaches
    // nothing.
    let closed = false
    const endless = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('data: ' + 'x'.repeat(65 * 1024 * 1024))) },
      pull() { return new Promise(() => {}) },
      cancel() { closed = true },
    })
    await assert.rejects(
      () => open(new Response(endless, { status: 200 }), 'fixture-model'),
      /without a newline/,
      `${name}: an unterminated line must stop the peek`,
    )
    assert.equal(closed, true, `${name}: a peek the decoder gave up on must release the reader`)
  }
})

test('a truncated refusal body keeps the status the upstream chose', async () => {
  const { openTraeResponse } = require('../src/trae-shim.ts')
  const { openQoderResponse } = require('../src/qoder-shim.ts')

  for (const [name, open, message] of [
    ['trae', openTraeResponse, 'Trae SOLO returned HTTP 429'],
    ['qoder', openQoderResponse, 'Qoder returned HTTP 429'],
  ]) {
    const source = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"error":{"message":"rate limited"'))
        controller.error(new Error('socket reset'))
      },
    })
    const relayed = await open(new Response(source, { status: 429 }), 'fixture-model')
    assert.equal(relayed.status, 429, `${name}: the upstream status must survive a truncated body`)
    const body = await relayed.json()
    assert.ok(body.error.message.includes(message), `${name}: the status text must survive too`)
  }
})

test('a Qoder failure nested under details keeps the message a user can act on', () => {
  const { unwrapFailure } = require('../src/qoder-sse.ts')
  const nested = unwrapFailure({ errorCode: '10605', message: 'Login expired', details: { reqId: 1 } })
  assert.equal(nested.code, '10605')
  assert.equal(nested.detail, 'Login expired')
  // With no message anywhere on the way down, the object is still a better
  // description than an empty string.
  assert.equal(unwrapFailure({ code: '1', details: { reqId: 7 } }).detail, '{"reqId":7}')
})

/**
 * A daily-limit frame's retry hint is read from wherever the frame carries it.
 *
 * The quota branch reads the hint, and a frame that reports the wait only
 * inside its message - how Qoder writes a daily-limit refusal - came back with
 * none, so the pool retried at once and collected the same refusal from every
 * account in turn.
 */
test('a Qoder retry hint is read from wherever the frame carries it', () => {
  const { retryAfterSecondsOf } = require('../src/qoder-sse.ts')
  assert.equal(retryAfterSecondsOf({ retryAfterSeconds: 120 }), 120)
  assert.equal(retryAfterSecondsOf({ message: JSON.stringify({ retryAfterSeconds: 45 }) }), 45)
  // A carried zero is the decoder's "no hint" placeholder, not a zero-second
  // wait, so the nested answer must still be consulted.
  assert.equal(retryAfterSecondsOf({
    retryAfterSeconds: 0, message: JSON.stringify({ retryAfterSeconds: 45 }),
  }), 45)
  assert.equal(retryAfterSecondsOf({ message: 'no hint here' }), 0)
})

test('a truncated tool-call turn keeps the upstream finish_reason', async () => {
  const { bridgeQoderStream } = require('../src/qoder-shim.ts')
  const { bridgeTraeStream } = require('../src/trae-shim.ts')
  const encoder = new TextEncoder()
  const toolCall = { index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }

  const qoderBody = await new Response(bridgeQoderStream(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [toolCall] }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\n`,
      ))
      controller.close()
    },
  }), 'fixture-model')).text()
  assert.match(qoderBody, /"finish_reason":"length"/, 'qoder must not turn a truncated turn into a tool-call turn')
  assert.match(qoderBody, /"tool_calls"/, 'the tool call itself still reaches the client')

  const traeBody = await new Response(bridgeTraeStream(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(
        `data: ${JSON.stringify({ response: '', tool_calls: [toolCall], finish_reason: 'length' })}\n\n`,
      ))
      controller.close()
    },
  }), 'fixture-model')).text()
  assert.match(traeBody, /"finish_reason":"length"/, 'trae must not turn a truncated turn into a tool-call turn')
})
/**
 * The rule itself: only `stop` and silence lose to the tool-call verdict.
 */
test('only a stop verdict is replaced by tool_calls', () => {
  const { openAIFinishReason } = require('../src/loopback.ts')
  assert.equal(openAIFinishReason('stop', true), 'tool_calls')
  assert.equal(openAIFinishReason(undefined, true), 'tool_calls')
  assert.equal(openAIFinishReason('', true), 'tool_calls')
  assert.equal(openAIFinishReason('length', true), 'length')
  assert.equal(openAIFinishReason('content_filter', true), 'content_filter')
  assert.equal(openAIFinishReason('stop', false), 'stop')
  assert.equal(openAIFinishReason(undefined, false), 'stop')
})
