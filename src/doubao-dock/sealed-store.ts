/** Saved sessions use current-user DPAPI on Windows and a local AES-GCM key elsewhere.
 * The non-Windows key is a portable owner-only file, not machine/user binding.
 */
import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'

const KEY_FILE = 'credentials.key'
const MAGIC = Buffer.from('DSHD1:', 'latin1')
const IV_BYTES = 12
const TAG_BYTES = 16
const DPAPI_OK = 'DSH_DPAPI_OK:'
class InvalidLocalKey extends Error {}

function syncDirectory(directory: string): void {
  if (process.platform === 'win32') return
  const fd = openSync(directory, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function powershellPath(): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
  const direct = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(direct) ? direct : 'powershell.exe'
}

function dpapi(mode: 'protect' | 'unprotect', blob: Buffer): Buffer {
  const operation = mode === 'protect' ? 'Protect' : 'Unprotect'
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes = [System.Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    '$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
    `$protected = [System.Security.Cryptography.ProtectedData]::${operation}($bytes, $null, $scope)`,
    `[Console]::Out.Write('${DPAPI_OK}' + [System.Convert]::ToBase64String($protected))`,
  ].join('\r\n')
  const result = spawnSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', windowsHide: true, input: blob.toString('base64'), maxBuffer: 8_000_000, timeout: 15_000,
    env: Object.fromEntries(['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'OS', 'PROCESSOR_ARCHITECTURE'].flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
  })
  if (result.error || result.status !== 0) throw new Error('Windows DPAPI 暂时不可用。')
  const line = result.stdout.split(/\r?\n/).reverse().find(value => value.trim().startsWith(DPAPI_OK))
  if (!line) throw new Error('Windows DPAPI 未返回可用的密封凭据。')
  return Buffer.from(line.trim().slice(DPAPI_OK.length), 'base64')
}

/** Reading encrypted state must never create or replace its missing key. */
function readAesKey(directory: string): Buffer {
  const fd = openSync(join(directory, KEY_FILE), 'r')
  try {
    if (fstatSync(fd).size !== 32) throw new InvalidLocalKey('本地凭据密钥格式无效。')
    const key = Buffer.alloc(33)
    if (readSync(fd, key, 0, 33, 0) !== 32) throw new InvalidLocalKey('本地凭据密钥格式无效。')
    return key.subarray(0, 32)
  } finally { closeSync(fd) }
}

/** Called only while persisting sessions whose plaintext is already available. */
function writableAesKey(directory: string): Buffer {
  try { return readAesKey(directory) } catch (error) {
    if (error instanceof InvalidLocalKey) {
      // Keep a malformed key for manual recovery; do not silently destroy it.
      renameSync(join(directory, KEY_FILE), join(directory, `credentials.key-recovery-${randomUUID()}`))
    } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700)
  const key = randomBytes(32)
  let fd: number
  try { fd = openSync(join(directory, KEY_FILE), 'wx', 0o600) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return readAesKey(directory)
    throw error
  }
  try { writeFileSync(fd, key); fsyncSync(fd) } finally { closeSync(fd) }
  chmodSync(join(directory, KEY_FILE), 0o600)
  syncDirectory(directory)
  return key
}

export function sealSecret(directory: string, plaintext: string, options: { createKey?: boolean } = {}): string {
  const bytes = Buffer.from(plaintext, 'utf8')
  if (process.platform === 'win32') return `dpapi:${dpapi('protect', bytes).toString('base64')}`
  const key = options.createKey === false ? readAesKey(directory) : writableAesKey(directory)
  const iv = randomBytes(IV_BYTES), cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(bytes), cipher.final()])
  return `aes:${Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]).toString('base64')}`
}

export function unsealSecret(directory: string, sealed: string): string {
  const colon = sealed.indexOf(':')
  const kind = sealed.slice(0, colon), payload = sealed.slice(colon + 1)
  if (colon < 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new Error('密封凭据格式无效。')
  const bytes = Buffer.from(payload, 'base64')
  if (kind === 'dpapi') return dpapi('unprotect', bytes).toString('utf8')
  if (kind !== 'aes' || bytes.length < MAGIC.length + IV_BYTES + TAG_BYTES || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('未知的密封凭据格式。')
  let offset = MAGIC.length
  const iv = bytes.subarray(offset, offset += IV_BYTES), tag = bytes.subarray(offset, offset += TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', readAesKey(directory), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(bytes.subarray(offset)), decipher.final()]).toString('utf8')
}
