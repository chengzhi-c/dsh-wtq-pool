/**
 * The shared core's own behaviour, pinned case by case.
 *
 * Each case names the observable it pins, and each is built so it fails if the
 * fix is reverted. Every auth directory is a scratch one and every upstream is
 * a stub, so nothing here reaches the network or a real install.
 */
const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

require('./ts-loader.cjs')

const scratch = (label) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-hardening-${label}-`))
  after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}
const encoder = new TextEncoder()
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** One readable WorkBuddy sign-in file, the shape the desktop app writes. */
function writeSignIn(dir) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), JSON.stringify({
    auth: { accessToken: 'original-token', refreshToken: '', expiresAt: Date.now() + 3600000 },
    account: { uin: 'u-1', nickname: 'Fixture' },
  }))
  return dir
}

/** One readable sign-in file with a chosen identity, so a test can swap accounts. */
function writeAccountSignIn(dir, uin, nickname) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop-ai.info'), JSON.stringify({
    auth: { accessToken: `token-${uin}`, refreshToken: `refresh-${uin}`, expiresAt: Date.now() + 3600000, lastRefreshTime: Date.now() },
    account: { uin, nickname },
  }))
}

test('an account overwritten by the next global sign-in is kept and keeps serving', async () => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const root = scratch('global-switch')
  const authDir = path.join(root, 'auth')
  const dataPath = path.join(root, 'data')

  writeAccountSignIn(authDir, 'uin-first', 'First')
  const pool = new WorkBuddyAccountPool({ authDirs: [authDir], dataPath: () => dataPath })
  assert.equal((await pool.scan()).length, 1, 'the first sign-in is discovered')

  // The app signs in elsewhere: same live file, new identity.
  writeAccountSignIn(authDir, 'uin-second', 'Second')
  const accounts = await pool.scan()
  assert.equal(accounts.length, 2, 'the overwritten account is still listed')
  const first = accounts.find(account => account.credential.uin === 'uin-first')
  const second = accounts.find(account => account.credential.uin === 'uin-second')
  // The international client keeps one live file and no snapshots, so nothing on
  // disk holds this account any more: only the archive does. That is what the flag
  // reports now.
  assert.equal(first?.archived, true, 'the overwritten account lives in the archive alone')
  assert.equal(second?.archived, undefined, 'the live account is not archived')
  assert.deepEqual(
    pool.available(Date.now()).map(account => account.credential.uin).sort(),
    ['uin-first', 'uin-second'],
    'the archived account is still handed out: its token has not expired',
  )

  // Signing the first account back in makes it live again.
  writeAccountSignIn(authDir, 'uin-first', 'First')
  const restored = await pool.scan()
  assert.equal(
    restored.find(account => account.credential.uin === 'uin-first')?.archived,
    undefined,
    'a re-signed account leaves the archive',
  )
})

test('a damaged credential archive is left untouched', async () => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const root = scratch('damaged-archive')
  const authDir = path.join(root, 'auth')
  const dataPath = path.join(root, 'data')
  writeAccountSignIn(authDir, 'uin-live', 'Live')
  fs.mkdirSync(dataPath, { recursive: true })
  const archive = path.join(dataPath, 'credentials-archive.json')
  for (const damaged of [
    '{"version":1,"entries":[', 'null', '{"version":1,"entries":{}}',
    '{"version":1,"entries":[{"id":"fixture","accessToken":null,"refreshToken":"recoverable-fixture"}]}',
  ]) {
    fs.writeFileSync(archive, damaged)
    const pool = new WorkBuddyAccountPool({ authDirs: [authDir], dataPath: () => dataPath })
    assert.equal((await pool.scan()).length, 1)
    writeAccountSignIn(authDir, 'uin-next', 'Next')
    await pool.scan()
    assert.equal(fs.readFileSync(archive, 'utf8'), damaged)
  }
})

test('an archived account stops serving once its token expires', async () => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const root = scratch('global-switch-expiry')
  const authDir = path.join(root, 'auth')
  const dataPath = path.join(root, 'data')

  fs.mkdirSync(authDir, { recursive: true })
  fs.writeFileSync(path.join(authDir, 'workbuddy-desktop-ai.info'), JSON.stringify({
    auth: { accessToken: 'token-first', refreshToken: '', expiresAt: Date.now() + 60000 },
    account: { uin: 'uin-first', nickname: 'First' },
  }))
  const pool = new WorkBuddyAccountPool({ authDirs: [authDir], dataPath: () => dataPath })
  await pool.scan()

  // The switch, then enough time for the archived token to lapse.
  writeAccountSignIn(authDir, 'uin-second', 'Second')
  await pool.scan()
  const later = Date.now() + 2 * 60000
  assert.deepEqual(
    pool.available(later).map(account => account.credential.uin),
    ['uin-second'],
    'an archived account with an expired token is not handed out',
  )
})

test('a repointed auth directory is not repopulated by the scan already running', async () => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const oldDir = writeSignIn(path.join(scratch('repoint'), 'old'))
  const newDir = path.join(scratch('repoint'), 'new')
  fs.mkdirSync(newDir, { recursive: true })

  const pool = new WorkBuddyAccountPool({ authDirs: [oldDir] })
  const inFlight = pool.scan()
  // The walk is suspended on its first directory read here.
  assert.equal(pool.applyConfig({ authDirs: [newDir] }), true, 'a repoint empties the pool')
  await inFlight
  assert.equal(pool.list().length, 0, 'the superseded walk must not refill the pool from the old directory')

  // The caller's follow-up scan reads the new directory and stays empty.
  await pool.scan()
  assert.equal(pool.list().length, 0, 'the new directory has no sign-in')
})

test('clearing the pool retires an in-flight scan before its next write', async (t) => {
  for (const boundary of ['sign-in read', 'archive read', 'archive mkdir', 'archive temp write', 'adoption mkdir']) {
    await t.test(boundary, async (t) => {
      const { WorkBuddyAccountPool } = require('../src/accounts.ts')
      const io = require('node:fs/promises')
      const directory = scratch('clear-scan')
      const auth = writeSignIn(path.join(directory, 'auth'))
      const data = path.join(directory, 'data')
      const archive = path.join(data, 'credentials-archive.json')
      const own = path.join(data, 'signins')
      const signIn = path.join(auth, 'workbuddy-desktop.info')
      if (boundary === 'adoption mkdir') fs.renameSync(signIn, path.join(auth, 'snapshot.info'))
      const method = boundary.endsWith('mkdir') ? 'mkdir' : boundary === 'archive temp write' ? 'writeFile' : 'readFile'
      const original = io[method]
      let release, reached
      const gate = new Promise((resolve) => { release = resolve })
      const waiting = new Promise((resolve) => { reached = resolve })
      t.mock.method(io, method, async (file, ...args) => {
        const target = String(file)
        const hit = boundary === 'sign-in read' ? target === signIn
          : boundary === 'archive read' ? target === archive
          : boundary === 'archive mkdir' ? target === data
          : boundary === 'adoption mkdir' ? target === own
          : target.startsWith(archive + '.') && target.endsWith('.tmp')
        if (hit && boundary === 'archive read') { reached(); await gate }
        const answer = await original(file, ...args)
        if (hit && boundary !== 'archive read') { reached(); await gate }
        return answer
      })
      const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data })
      const scan = pool.scan()
      try {
        await waiting
        pool.clear()
        release()
        await scan
        assert.equal(pool.list().length, 0, 'the retired scan must not put credentials back into the pool')
        assert.equal(fs.existsSync(archive), boundary === 'adoption mkdir', 'no archive write may start after clear')
        assert.deepEqual(fs.existsSync(own) ? fs.readdirSync(own) : [], [], 'no sign-in may be adopted after clear')
        assert.equal(fs.existsSync(data) && fs.readdirSync(data).some((file) => file.endsWith('.tmp')), false,
          'a retired archive write must not leave its temporary credentials behind')
      } finally {
        release()
        await scan
      }
    })
  }
})

test('a new scan after clear is not joined to or released by the retired scan', async (t) => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const io = require('node:fs/promises')
  const directory = scratch('clear-rescan')
  const auth = writeSignIn(path.join(directory, 'auth'))
  const signIn = path.join(auth, 'workbuddy-desktop.info')
  const readFile = io.readFile
  const releases = []
  let reads = 0
  t.mock.method(io, 'readFile', async (file, ...args) => {
    if (String(file) === signIn) {
      reads += 1
      await new Promise((resolve) => { releases.push(resolve) })
    }
    return readFile(file, ...args)
  })
  const pool = new WorkBuddyAccountPool({ authDirs: [auth] })
  const first = pool.scan()
  let second, joined
  try {
    while (reads === 0) await tick()
    pool.clear()
    second = pool.scan()
    for (let attempt = 0; attempt < 100 && reads < 2; attempt += 1) await tick()
    assert.equal(reads, 2, 'the new lifecycle must start its own walk immediately')
    releases[0]()
    await first
    joined = pool.scan()
    await tick()
    assert.equal(reads, 2, 'the old finally must not release the new scan slot')
    releases[1]()
    await Promise.all([second, joined])
    assert.equal(pool.list().length, 1, 'the new scan may populate the pool normally')
  } finally {
    for (const release of releases) release()
    await Promise.allSettled([first, second, joined])
  }
})

for (const method of ['rescan', 'acquire']) test(`a waiting ${method} does not restart discovery after clear`, async (t) => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const io = require('node:fs/promises')
  const directory = scratch('clear-waiter')
  const auth = writeSignIn(path.join(directory, 'auth'))
  const data = path.join(directory, 'data')
  const readFile = io.readFile
  let release, reached
  const gate = new Promise((resolve) => { release = resolve })
  const waiting = new Promise((resolve) => { reached = resolve })
  t.mock.method(io, 'readFile', async (file, ...args) => {
    if (String(file) === path.join(auth, 'workbuddy-desktop.info')) { reached(); await gate }
    return readFile(file, ...args)
  })
  const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data })
  const scan = pool.scan()
  const request = pool[method]()
  try {
    await waiting
    pool.clear()
    release()
    await Promise.all([scan, request])
    assert.equal(pool.list().length, 0, 'the caller belongs to the cleared lifecycle too')
    assert.equal(fs.existsSync(path.join(data, 'credentials-archive.json')), false)
  } finally {
    release()
    await Promise.allSettled([scan, request])
  }
})

for (const existed of [true, false]) test(`a retired ${existed ? 'empty' : 'missing'} deletion read cannot replace a completed removal`, async (t) => {
  const { WorkBuddyAccountPool, writeOwnSignIn } = require('../src/accounts.ts')
  const io = require('node:fs/promises')
  const directory = scratch('clear-delete')
  const auth = path.join(directory, 'auth')
  const data = path.join(directory, 'data')
  const own = path.join(data, 'signins')
  const deleted = path.join(data, 'deleted-signins.json')
  fs.mkdirSync(auth)
  const signIn = await writeOwnSignIn(own, {
    accessToken: 'fixture-delete-token', refreshToken: '', expiresAtMs: Date.now() + 3600000,
    domain: 'www.codebuddy.cn', uid: 'fixture-delete', uin: 'fixture-delete', nickname: 'Fixture',
    enterpriseId: '', lastRefreshAtMs: Date.now() - 3600000,
  })
  fs.copyFileSync(signIn, path.join(auth, 'snapshot.info'))
  if (existed) fs.writeFileSync(deleted, '{"version":1,"entries":{}}')
  let releaseRead, readReached, releaseWrite, writeReached
  const reading = new Promise((resolve) => { readReached = resolve })
  const readGate = new Promise((resolve) => { releaseRead = resolve })
  const writing = new Promise((resolve) => { writeReached = resolve })
  const writeGate = new Promise((resolve) => { releaseWrite = resolve })
  const readFile = io.readFile, rename = io.rename
  let firstRead = true
  t.mock.method(io, 'readFile', async (file, ...args) => {
    if (String(file) !== deleted || !firstRead) return readFile(file, ...args)
    firstRead = false
    const answer = await readFile(file, ...args).then((value) => ({ value }), (error) => ({ error }))
    readReached()
    await readGate
    if (answer.error) throw answer.error
    return answer.value
  })
  t.mock.method(io, 'rename', async (from, to, ...args) => {
    const answer = await rename(from, to, ...args)
    if (String(to) === deleted) { writeReached(); await writeGate }
    return answer
  })
  const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data })
  const scan = pool.scan()
  let removing
  try {
    await reading
    pool.clear()
    await pool.scan()
    removing = pool.removeOwnSignIn(pool.list()[0].id)
    await writing
    releaseRead()
    await scan
    releaseWrite()
    assert.equal(await removing, true)
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(deleted, 'utf8')).entries).length, 1)
    await pool.scan()
    assert.equal(pool.list().length, 0, 'the retained snapshot must remain hidden by the persisted deletion')
  } finally {
    releaseRead()
    releaseWrite()
    await Promise.allSettled([scan, removing])
  }
})

for (const mode of ['disabled', 'removed', 'model cooldown', 'all unavailable']) test(`acquire rechecks a fallback refresh after ${mode}`, async () => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const directory = scratch('acquire-refresh')
  const now = Date.now()
  const authDirs = ['a', 'b', 'c'].map((name, index) => {
    const dir = path.join(directory, name)
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), JSON.stringify({
      auth: { accessToken: `token-${name}`, refreshToken: `refresh-${name}`, expiresAt: now + 60000, lastRefreshTime: now - index * 1000 },
      account: { uin: name, nickname: name },
    }))
    return dir
  })
  const rejected = new Set()
  const refreshed = []
  const pool = new WorkBuddyAccountPool({ authDirs, client: {
    async refreshToken(credential) {
      refreshed.push(credential.uin)
      await Promise.resolve()
      if (credential.uin !== 'c' || mode === 'all unavailable') {
        const id = pool.list().find(account => account.credential.uin === credential.uin).id
        rejected.add(id)
        if (mode === 'removed') pool.applyRemoved(rejected)
        else if (mode === 'model cooldown') pool.penalize(id, now + 60000, 'hy3')
        else pool.applyConfig({ disabledAccountIds: [...rejected] })
      }
      return { accessToken: `renewed-${credential.uin}`, refreshToken: `renewed-refresh-${credential.uin}`, expiresInSec: 3600 }
    },
  } })
  await pool.scan()
  const account = await pool.acquire('hy3', 'cn')
  assert.equal(account?.credential.uin, mode === 'all unavailable' ? undefined : 'c',
    'every refreshed candidate must still be eligible before it is handed out')
  assert.deepEqual(refreshed, ['a', 'b', 'c'], 'each candidate is refreshed at most once and exhaustion terminates')
})

for (const fails of [false, true]) test(`a manual rescan reads after the ${fails ? 'failed' : 'successful'} scan already running`, async (t) => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const directory = scratch('manual-rescan')
  const pool = new WorkBuddyAccountPool({ authDirs: [directory] })
  const readOnce = pool.scanOnce
  let captured
  let release
  const snapshot = new Promise((resolve) => { captured = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  let walks = 0
  t.mock.method(pool, 'scanOnce', async function (dirs) {
    walks += 1
    const accounts = await readOnce.call(this, dirs)
    if (walks === 1) {
      captured(accounts)
      await gate
      if (fails) throw new Error('background scan failed')
    }
    return accounts
  })
  const background = Promise.allSettled([pool.scan(), pool.scan()])
  try {
    assert.deepEqual(await snapshot, [], 'the background scan read the empty directory')
    writeAccountSignIn(directory, 'uin-added', 'Added')
    const manual = Promise.all([pool.rescan(), pool.rescan()])
    assert.equal(walks, 1, 'ordinary requests share the existing walk; manual reads must wait for it')
    release()
    const results = await manual
    for (const accounts of results) assert.deepEqual(accounts.map(account => account.credential.uin), ['uin-added'],
      'a manual rescan must find the sign-in written after the old snapshot')
    assert.equal(walks, 2, 'simultaneous manual reads share one new walk')
    assert.deepEqual((await background).map(result => result.status),
      [fails ? 'rejected' : 'fulfilled', fails ? 'rejected' : 'fulfilled'])
  } finally {
    release()
    await background
  }
})

test('a caller hang-up cancels the upstream body', async () => {
  const { withIdleWatchdog } = require('../src/upstream.ts')
  const controller = new AbortController()
  let cancelled = false
  const source = new ReadableStream({
    start(stream) { stream.enqueue(encoder.encode('first')) },
    cancel() { cancelled = true },
  })
  const watched = withIdleWatchdog(source, 60_000, controller.signal)
  const reader = watched.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'first')
  controller.abort()
  await tick()
  assert.equal(cancelled, true, 'the upstream read must be cancelled, not left running')
  await assert.rejects(() => reader.read(), 'the relayed stream must fail rather than hang')
})

test('an error body past the size limit is cancelled', async () => {
  const { readErrorBody } = require('../src/upstream.ts')
  let cancelled = false
  const body = new ReadableStream({
    start(stream) { stream.enqueue(encoder.encode('x'.repeat(64))) },
    cancel() { cancelled = true },
  })
  const text = await readErrorBody(new Response(body, { status: 429 }), 10)
  assert.equal(text.length, 10, 'the bound is still exact')
  await tick()
  assert.equal(cancelled, true, 'the oversized error body must be released')
})

test('a container acknowledgement does not blank an envelope business code', () => {
  const { unwrapFailure } = require('../src/qoder-sse.ts')
  for (const [frame, code] of [
    [{ code: 10605, details: { code: 0, reqId: 1 } }, '10605'],
    [{ errorCode: '110', details: { code: 0, reqId: 1 } }, '110'],
    [{ code: 0, details: { code: 10605 } }, '10605'],
    [{ code: 0, message: '{"code":10605}' }, '10605'],
    [{ code: '10605', message: '{"retryAfterSeconds":30}' }, '10605'],
    [{ code: 0 }, ''],
  ]) assert.equal(unwrapFailure(frame).code, code, JSON.stringify(frame))
})

test('a nested message does not overwrite the envelope\'s actionable sentence', () => {
  const { unwrapFailure } = require('../src/qoder-sse.ts')
  const failure = unwrapFailure({
    code: 105,
    message: 'Login expired',
    details: { message: 'request rejected', reqId: 7 },
  })
  assert.equal(failure.detail, 'Login expired',
    'the sentence the user can act on has to survive the walk into details')
  assert.equal(unwrapFailure({ message: '{"code":10605,"message":"queue full"}' }).detail,
    'queue full', 'a message that is only a JSON wrapper is still replaced by the inner sentence')
})

test('a caller hang-up releases an error body', async () => {
  const { readErrorBody } = require('../src/upstream.ts')
  const controller = new AbortController()
  let cancelled = false
  const body = new ReadableStream({
    start(stream) { stream.enqueue(encoder.encode('partial')) },
    cancel() { cancelled = true },
  })
  const reading = readErrorBody(new Response(body, { status: 429 }), 300, controller.signal)
  await tick()
  controller.abort()
  const outcome = await Promise.race([
    reading.then((text) => ({ text })),
    // Wide enough to survive a loaded machine, far below the ten-second
    // deadline the read used to wait out.
    new Promise((resolve) => { setTimeout(() => resolve({ timeout: true }), 2000) }),
  ])
  assert.equal(outcome.timeout, undefined, 'a hang-up must end the read, not wait out the error-body deadline')
  assert.equal(outcome.text, 'partial', 'whatever arrived is still reported')
  await tick()
  assert.equal(cancelled, true, 'the upstream body must be released on a hang-up')
})

/**
 * A slow consumer must not be fed the whole turn.
 *
 * Both vendor bridges ran their read loop inside `start`, which drained the
 * upstream response into the stream's own queue whatever the consumer was
 * doing: a client that paused mid-turn buffered the rest of the reply in the
 * gateway's memory. The read is driven by `pull` now, so the upstream is read
 * only as fast as the client takes it.
 */
for (const source of ['qoder', 'trae']) {
  test(`a paused consumer does not make the ${source} bridge drain the turn`, async () => {
    const { bridgeQoderStream } = require('../src/qoder-shim.ts')
    const { bridgeTraeStream } = require('../src/trae-shim.ts')
    const wire = source === 'qoder'
      ? 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'
      : 'event: output\ndata: {"response":"hello"}\n\n'
    const total = 200
    let produced = 0
    const upstream = new ReadableStream({
      pull(controller) {
        produced += 1
        controller.enqueue(encoder.encode(wire))
        if (produced === total) controller.close()
      },
    })
    const relay = source === 'qoder' ? bridgeQoderStream(upstream, 'model') : bridgeTraeStream(upstream, 'model')
    // Nobody reads the relay yet: it may fill its own queue, but the upstream
    // must not be read to the end on the client's behalf.
    await tick()
    await tick()
    assert.ok(produced <= 2, `the bridge read ${produced} of ${total} chunks with no consumer`)
    const body = await new Response(relay).text()
    assert.equal(produced, total, 'the whole turn is still delivered once the client reads')
    assert.match(body, /\[DONE\]/, 'the turn still ends the way a client can finish on')
  })
}

test('a Qoder turn ends for the client when the upstream holds the socket open', async () => {
  const { QoderUpstreamClient } = require('../src/qoder-client.ts')
  const { openQoderResponse } = require('../src/qoder-shim.ts')
  for (const withUsage of [true, false]) {
    let controller, cancelled = false, timer
    const upstream = new ReadableStream({
      start(next) {
        controller = next
        next.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant","content":"PONG"}}]}\n\n'))
        next.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"-WTQ"},"finish_reason":"stop"}]}\n\n'))
        if (withUsage) next.enqueue(encoder.encode('data: {"choices":[],"usage":{"total_tokens":42}}\n\n'))
      },
      cancel() { cancelled = true },
    })
    const client = new QoderUpstreamClient({
      region: 'cn', credential: async () => ({ userID: 'fixture', token: 'fixture-token' }),
      fetchImpl: async () => new Response(upstream, { headers: { 'content-type': 'text/event-stream' } }),
    })
    const read = (async () => {
      const result = await client.chatStream('{"model":"qfmodel","messages":[{"role":"user","content":"hi"}]}', 'qfmodel')
      assert.equal(result.ok, true)
      return (await openQoderResponse(result.response, 'qfmodel')).text()
    })()
    try {
      const body = await Promise.race([
        read,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('finished Qoder turn stayed open')), 5000) }),
      ])
      assert.match(body, /PONG/)
      assert.match(body, /-WTQ/)
      if (withUsage) assert.match(body, /"total_tokens":42/)
      assert.match(body, /"finish_reason":"stop"/)
      assert.equal((body.match(/data: \[DONE\]/g) || []).length, 1)
      assert.doesNotMatch(body, /upstream_error/)
      assert.equal(cancelled, true, 'the finished upstream must be released')
    } finally {
      clearTimeout(timer)
      if (!cancelled) controller.close()
      await read.catch(() => {})
    }
  }
})

test('a role-only Qoder frame does not commit a refusal that follows it', async () => {
  // The peek used to treat any non-empty `choices` as output. Qoder sends the
  // role delta first, so a refusal in the very next frame was relayed as a 200
  // stream and the next account was never tried.
  const { openQoderResponse } = require('../src/qoder-shim.ts')
  const encoder = new TextEncoder()
  const upstream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'))
      controller.enqueue(encoder.encode('data: {"code":110,"message":"daily quota spent","retryAfterSeconds":3600}\n\n'))
      controller.close()
    },
  })
  const answer = await openQoderResponse(new Response(upstream, { status: 200 }), 'qfmodel')
  assert.equal(answer.status, 429, 'the refusal must surface as a real status so failover can run')
  assert.equal(answer.headers.get('retry-after'), '3600', 'and it must keep the upstream wait')
})

test('a role frame does not hide the stream while the first token is slow', async () => {
  // Waiting for output fixed the role-then-refusal case but hid the 200 for the
  // whole thinking phase. A short grace covers a refusal that follows at once;
  // after that the turn commits and a late token still arrives in order.
  const { openQoderResponse } = require('../src/qoder-shim.ts')
  const encoder = new TextEncoder()
  let control
  const upstream = new ReadableStream({
    start(controller) {
      control = controller
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'))
    },
  })
  const first = await Promise.race([
    openQoderResponse(new Response(upstream, { status: 200 }), 'qfmodel').then((answer) => ({ answer })),
    new Promise((resolve) => { setTimeout(() => resolve({ timeout: true }), 2500) }),
  ])
  assert.notEqual(first.timeout, true, 'the role frame must not hold the headers for the thinking phase')
  control.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"late token"}}]}\n\ndata: [DONE]\n\n'))
  control.close()
  const text = await first.answer.text()
  assert.equal((text.match(/late token/g) ?? []).length, 1,
    'the token that followed the grace reaches the client once, in order')
})

test('a nested queue wait survives the outer display sentence', () => {
  const { unwrapFailure, retryAfterSecondsOf, decodeQoderFrame } = require('../src/qoder-sse.ts')
  const frame = {
    code: 10605,
    message: 'queue full',
    details: { message: '{"retryAfterSeconds":60,"queueType":"chat"}' },
  }
  const failure = unwrapFailure(frame)
  assert.equal(failure.detail, 'queue full', 'the card keeps the sentence the vendor put on the envelope')
  assert.match(failure.signals, /retryAfterSeconds/, 'the nested descriptor is still available to the classifier')
  assert.equal(retryAfterSecondsOf(frame), 60, 'and its wait is read through the nesting')
  assert.equal(decodeQoderFrame(JSON.stringify(frame)).retryAfterSeconds, 60,
    'the decoder carries the same wait to the gateway')
})

test('a generic outer sentence does not hide a nested sign-in refusal from the classifier', () => {
  const { unwrapFailure } = require('../src/qoder-sse.ts')
  const { classifyQoderFailure } = require('../src/qoder-shim.ts')
  const failure = unwrapFailure({ message: 'Request failed', details: { message: 'Login expired' } })
  const classified = classifyQoderFailure({
    code: failure.code,
    message: failure.detail,
    signals: failure.signals,
  })
  assert.equal(classified.status, 401, 'the nested sentence still says the sign-in is gone')
  assert.equal(classified.kind, 'authentication')
})

test('a finished Qoder turn does not wait for the socket to close', async () => {
  const { openQoderResponse } = require('../src/qoder-shim.ts')
  const encoder = new TextEncoder()
  let cancelled = false
  const upstream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'))
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'))
      controller.enqueue(encoder.encode('data: {"choices":[],"usage":{"total_tokens":7}}\n\n'))
    },
    cancel() { cancelled = true },
  })
  const answer = await Promise.race([
    openQoderResponse(new Response(upstream, { status: 200 }), 'qfmodel'),
    new Promise((resolve) => { setTimeout(() => resolve({ timeout: true }), 1000) }),
  ])
  assert.notEqual(answer.timeout, true, 'a finish frame ends the peek even when the upstream holds the socket')
  assert.equal(answer.status, 200)
  await answer.body.cancel().catch(() => {})
  assert.equal(cancelled, true, 'the upstream stream is released with the relay')
})

test('the catalog knows whether its roster came from the upstream', () => {
  const { WorkBuddyCatalog } = require('../src/catalog.ts')
  const catalog = new WorkBuddyCatalog()
  assert.equal(catalog.hasLiveRoster(), false, 'the static fallback is not a live roster')
  const flash = catalog.visible().find(model => model.id === 'deepseek-v4.1-flash')
  assert.deepEqual(flash.supportedEfforts, ['low', 'high', 'max'], 'a restored session has a thinking menu before the first directory read')
  assert.equal(flash.defaultThinkingLevel, 'high')
  catalog.update([{ id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 200000, maxOutputTokens: 128000, supportsImages: true }])
  assert.equal(catalog.hasLiveRoster(), true, 'a roster the upstream answered with is live')
  const empty = new WorkBuddyCatalog()
  empty.update([])
  assert.equal(empty.hasLiveRoster(), false, 'an empty read is not a roster')
})

/**
 * A Trae check-in answer that omits `enable` still means check-in is on.
 *
 * The upstream sends the flag when it is off for an account, so reading it with
 * a strict `=== true` helper turned every ordinary account into "this account
 * has no check-in": the batch skipped it without ever asking, the panel hid the
 * button and said the account had no campaign, and nothing reported a failure.
 */
test('a Trae check-in answer with no `enable` field is read as enabled', async () => {
  const { TraeSoloUpstreamClient } = require('../src/trae-upstream.ts')
  const client = (payload) => new TraeSoloUpstreamClient({
    credential: async () => ({ region: 'cn', accessToken: 'fixture-token', refreshToken: 'fixture-refresh' }),
    identity: async () => ({ deviceId: 'fixture-device' }),
    fetchImpl: async () => new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
  const on = await client({ code: 0, credits: 300 }).fetchCheckinStatus()
  assert.equal(on.enable, true, 'an answer with no `enable` means check-in is on')
  assert.equal(on.credits, 300, 'and the rest of the answer is read as before')
  const off = await client({ code: 0, enable: false }).fetchCheckinStatus()
  assert.equal(off.enable, false, 'an explicit `false` is still off')
  const numeric = await client({ code: 0, enable: 1 }).fetchCheckinStatus()
  assert.equal(numeric.enable, true, 'a numeric flag is read the same way')
})

/** A value that names no hour must not normalise to midnight. */
test('an unreadable check-in hour is dropped, not read as 00:00', () => {
  const { normaliseCheckinHours } = require('../src/checkin-time.ts')
  assert.deepEqual(normaliseCheckinHours(['9']), [9], 'a readable hour is kept')
  assert.deepEqual(normaliseCheckinHours(['', null, false, '9']), [9], 'values that name no hour are dropped')
  assert.deepEqual(normaliseCheckinHours(['', null]), [9], 'nothing readable falls back to the default hour')
})

/** A body that is not JSON is relayed, and redacted like a parsed one. */
test('a plain-text upstream body is redacted before it is relayed', () => {
  const { liftUpstreamMessage } = require('../src/loopback.ts')
  const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJl'
  const plain = liftUpstreamMessage('refused: bad token ' + token)
  assert.doesNotMatch(plain, new RegExp(token), 'a body that is not JSON is redacted too')
  const envelope = liftUpstreamMessage(JSON.stringify({ error: 'bad token ' + token }))
  assert.doesNotMatch(envelope, new RegExp(token), 'a parsed envelope is redacted as before')
})

test('a Qoder signature draws its own request id', () => {
  const { buildCosyAuthHeaders } = require('../src/qoder-upstream.ts')
  const credential = { userID: 'user-1', token: 'token-1', name: 'n', email: 'e@example.com', machineID: 'machine-1' }
  const call = () => buildCosyAuthHeaders(Buffer.from('{}'), 'https://gateway.qoder.com.cn/v1/chat', credential)
  const headers = call()
  const payload = JSON.parse(Buffer.from(headers.Authorization.split('.')[1], 'base64').toString('utf8'))
  assert.match(headers['X-Request-Id'], /^[0-9a-f-]{36}$/u, 'the header carries a uuid')
  assert.notEqual(headers['X-Request-Id'], payload.requestId, 'the header and the signed payload do not share one id')
  assert.notEqual(call()['X-Request-Id'], headers['X-Request-Id'], 'and each request draws a new one')
})

test('a Trae zero expiry string stays undated instead of becoming January 2000', () => {
  const { normalizeTraeCredential } = require('../src/trae-discovery.ts')
  const parse = expiredAt => normalizeTraeCredential({ token: 'fixture', userId: 'fixture', expiredAt }, 'cn', 'desktop').expiresAtMs
  for (const expiry of [0, '0', -1, '-1']) assert.equal(parse(expiry), 0)
  assert.equal(parse('1800000000'), 1800000000000)
  assert.equal(parse('2027-01-01T00:00:00Z'), Date.parse('2027-01-01T00:00:00Z'))
})

const { prepareSoloBody } = require('../src/trae-upstream.ts')
const { QoderUpstreamClient } = require('../src/qoder-client.ts')
const { createQoderGateway } = require('../src/qoder-gateway.ts')

function decodeQoderBody(body) {
  const encoded = Buffer.from(body).toString()
  const third = Math.floor(encoded.length / 3)
  const unrotated = encoded.slice(encoded.length - third) + encoded.slice(third, encoded.length - third) + encoded.slice(0, third)
  const alphabet = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!$'
  const standard = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='
  const base64 = [...unrotated].map(character => standard[alphabet.indexOf(character)]).join('')
  return JSON.parse(Buffer.from(base64, 'base64').toString())
}

for (const vendor of ['Trae', 'Qoder']) {
  test(`${vendor} honors tool_choice none without losing conversation history`, async () => {
    const messages = [
      { role: 'user', content: 'What is the result?' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'call-1', content: '42' },
    ]
    const request = {
      model: 'fixture', messages,
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
    }
    let sent
    const client = new QoderUpstreamClient({
      region: 'cn', credential: async () => ({ userID: 'fixture-user', token: 'fixture-token' }),
      fetchImpl: async (_url, init) => {
        sent = decodeQoderBody(init.body)
        return new Response('data: [DONE]\n\n')
      },
    })
    const wire = async choice => {
      const body = JSON.stringify({ ...request, ...choice === undefined ? {} : { tool_choice: choice } })
      if (vendor === 'Trae') return JSON.parse(prepareSoloBody(body))
      const answer = await client.chatStream(body, 'fixture')
      assert.equal(answer.ok, true)
      await answer.response.text()
      return sent
    }
    assert.equal((await wire(undefined)).tools.length, 1)
    const restricted = await wire('none')
    assert.equal(restricted.tools?.length ?? 0, 0, 'a disabled tool must not be registered upstream')
    assert.equal(restricted.messages.length, 3)
    assert.equal(restricted.messages[2].tool_call_id, 'call-1')
  })
}

for (const code of [401, 403]) {
  test(`Qoder rotates past an in-stream ${code} without relying on English error text`, async () => {
    const credentials = [
      { userID: 'refused', token: 'fixture-refused' },
      { userID: 'healthy', token: 'fixture-healthy' },
    ]
    const attempts = [], held = []
    const gateway = createQoderGateway({
      region: 'cn', credentials: async () => credentials,
      onAttemptFailure: credential => held.push(credential.userID),
      fetchImpl: async (url, init) => {
        if (String(url).includes('/model/list')) {
          return Response.json({ chat: [{ key: 'fixture', display_name: 'Fixture' }] })
        }
        const user = new Headers(init.headers).get('cosy-user')
        attempts.push(user)
        return new Response(user === 'refused'
          ? `data: ${JSON.stringify({ body: { choices: [] }, code, message: 'Access denied' })}\n\n`
          : 'data: {"choices":[{"delta":{"content":"healthy answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } })
      },
    })
    try {
      await gateway.ready
      const answer = await fetch(gateway.baseUrl() + '/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hi' }] }),
      })
      const body = await answer.text()
      assert.equal(answer.status, 200, body)
      assert.match(body, /healthy answer/)
      assert.deepEqual(attempts, ['refused', 'healthy'])
      assert.deepEqual(held, ['refused'])
    } finally { await gateway.close() }
  })
}
