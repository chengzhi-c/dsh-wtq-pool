import { createContext, Script } from 'node:vm'
import { fullFormats } from 'ajv-formats/dist/formats.js'
import { compileSchema, draft04, draft07, draft2019, draft2020, extendDraft, isSchemaNode } from 'json-schema-library'
import type { Draft, JsonSchemaValidator, SchemaNode } from 'json-schema-library'

type DraftName = 'draft4' | 'draft7' | 'draft2019' | 'draft2020'

const SCHEMA_CACHE_LIMIT = 128

const PATTERN_MAX_LENGTH = 4096
const PATTERN_TIMEOUT_MS = 25
const PATTERN_BUDGET_MS = 1_000
const patternContext = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
const matchPattern = new Script('RegExp.prototype.test.call(regex, value)', { filename: 'wtq-tool-schema-match' })
let patternDeadline = 0

function limitPattern(regex: RegExp): void {
  if (regex.source.length > PATTERN_MAX_LENGTH) throw new RangeError('Tool schema pattern is too long')
  regex.test = (value: string) => {
    const remaining = Math.floor(patternDeadline - performance.now())
    if (remaining < 1) throw new RangeError('Tool schema pattern budget exhausted')
    patternContext.regex = regex
    patternContext.value = value
    return matchPattern.runInContext(patternContext, { timeout: Math.min(PATTERN_TIMEOUT_MS, remaining) }) === true
  }
}

const cache = new Map<string, SchemaNode>()

const KIND_2020 = new Set(['$dynamicAnchor', '$dynamicRef', 'prefixItems'])
const KIND_2019 = new Set(['$recursiveAnchor', '$recursiveRef'])
const SHARED_MODERN = new Set([
  '$anchor', '$vocabulary', 'dependentRequired', 'dependentSchemas',
  'maxContains', 'minContains', 'unevaluatedItems', 'unevaluatedProperties',
])
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependencies', 'dependentSchemas'])
const SCHEMA_LISTS = new Set(['allOf', 'anyOf', 'oneOf', 'items', 'prefixItems'])
const SUBSCHEMAS = new Set([
  'items', 'additionalItems', 'additionalProperties', 'contains', 'propertyNames', 'not', 'if', 'then', 'else',
  'unevaluatedItems', 'unevaluatedProperties',
])

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function* schemaKeywords(schema: unknown, depth = 0): Generator<string> {
  if (depth > 32 || !isJsonObject(schema)) return
  for (const [keyword, value] of Object.entries(schema)) {
    yield keyword
    if (SCHEMA_MAPS.has(keyword) && isJsonObject(value)) {
      for (const child of Object.values(value)) yield* schemaKeywords(child, depth + 1)
    } else if (SCHEMA_LISTS.has(keyword) && Array.isArray(value)) {
      for (const child of value) yield* schemaKeywords(child, depth + 1)
    } else if (SUBSCHEMAS.has(keyword)) {
      yield* schemaKeywords(value, depth + 1)
    }
  }
}

function draftOf(schema: unknown): DraftName | undefined {
  if (typeof schema === 'boolean') return 'draft7'
  if (!isJsonObject(schema)) return undefined
  if (typeof schema.$schema === 'string') {
    const declared = schema.$schema.toLowerCase()
    if (/^https?:\/\/json-schema[.]org\/draft-04\/schema#?$/.test(declared)) return 'draft4'
    if (/^https?:\/\/json-schema[.]org\/draft-0[67]\/schema#?$/.test(declared)) return 'draft7'
    if (/^https:\/\/json-schema\.org\/draft\/2019-09\/schema#?$/.test(declared)) return 'draft2019'
    if (/^https:\/\/json-schema\.org\/draft\/2020-12\/schema#?$/.test(declared)) return 'draft2020'
    return undefined
  }
  let recursive = false
  let modern = false
  for (const keyword of schemaKeywords(schema)) {
    if (KIND_2020.has(keyword)) return 'draft2020'
    if (KIND_2019.has(keyword)) recursive = true
    if (SHARED_MODERN.has(keyword)) modern = true
  }
  if (recursive) return 'draft2019'
  return modern ? 'draft2020' : 'draft7'
}

// Compare the decimal values carried by JSON. A tolerance on the quotient
// loses fractional steps for large numbers, while 0.3 % 0.1 rounds poorly.
function decimalParts(value: number) {
  const [mantissa, exponent] = Math.abs(value).toExponential().split('e')
  const digits = mantissa!.replace('.', '')
  return { digits: BigInt(digits), power: Number(exponent) - digits.length + 1 }
}

function isMultipleOf(value: number, step: number): boolean {
  if (step <= 0 || !Number.isFinite(step) || !Number.isFinite(value)) return false
  if (value === 0 || (Number.isSafeInteger(step) && Number.isSafeInteger(value))) return value % step === 0
  const amount = decimalParts(value)
  const unit = decimalParts(step)
  const power = amount.power - unit.power
  return power >= 0 && (amount.digits * 10n ** BigInt(power)) % unit.digits === 0n
}

const formats: Record<string, JsonSchemaValidator> = Object.create(null)
for (const [name, format] of Object.entries(fullFormats)) {
  const definition = typeof format === 'object' && 'validate' in format ? format : undefined
  const check = definition?.validate ?? format
  formats[name] = ({ data, node, pointer }) => {
    if (typeof data !== (definition?.type ?? 'string')) return
    const valid = check instanceof RegExp
      ? check.test(String(data))
      : typeof check !== 'function' || (check as (value: unknown) => boolean)(data)
    if (!valid) return node.createError('format-error', { pointer, schema: node.schema, value: data, format: name })
  }
}

function configure(draft: Draft): Draft {
  return extendDraft(draft, {
    formats,
    keywords: [
      {
        id: 'multipleOf', keyword: 'multipleOf',
        parse({ schema }) {
          if (schema.multipleOf !== undefined && !(typeof schema.multipleOf === 'number' && schema.multipleOf > 0)) {
            throw new Error('Invalid multipleOf')
          }
        },
        addValidate: ({ schema }) => schema.multipleOf !== undefined,
        validate({ data, node, pointer }) {
          const { schema } = node
          if (typeof data === 'number' && !isMultipleOf(data, schema.multipleOf)) {
            return node.createError('multiple-of-error', { pointer, schema, value: data, multipleOf: schema.multipleOf })
          }
        },
      },
      {
        id: 'uniqueItems', keyword: 'uniqueItems',
        parse({ schema }) {
          if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean') throw new Error('Invalid uniqueItems')
        },
        addValidate: ({ schema }) => schema.uniqueItems === true,
        validate({ data, node, pointer }) {
          if (!Array.isArray(data) || data.length < 2) return
          const seen = new Set<string>()
          for (const item of data) {
            const key = canonicalJson(item)
            if (seen.has(key)) return node.createError('unique-items-error', { pointer, schema: node.schema, value: key })
            seen.add(key)
          }
        },
      },
    ],
  })
}

const drafts = {
  draft4: configure(draft04), draft7: configure(draft07),
  draft2019: configure(draft2019), draft2020: configure(draft2020),
}

function validateWithinBudget(validator: SchemaNode, value: unknown): boolean {
  patternDeadline = performance.now() + PATTERN_BUDGET_MS
  try {
    return validator.validate(value).valid
  } finally {
    patternContext.value = undefined
    patternContext.regex = undefined
  }
}

const COMPATIBLE_KEYWORDS = new Set([
  'definitions', 'allowComments', 'nullable', '$comment', 'examples', 'readOnly', 'writeOnly',
  'contentEncoding', 'contentMediaType', 'contentSchema',
])

function prepareNode(node: SchemaNode): void {
  const { schema } = node
  if (node.$ref != null && !isSchemaNode(node.resolveRef())) throw new Error('Invalid schema reference')
  if (node.required && new Set(node.required).size !== node.required.length) throw new Error('Duplicate required property')
  if (schema.allowComments !== undefined && typeof schema.allowComments !== 'boolean') throw new Error('Invalid allowComments')
  for (const key of ['enum', 'allOf', 'anyOf', 'oneOf', 'type']) {
    if (Array.isArray(schema[key]) && schema[key].length === 0) throw new Error('Empty ' + key)
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minContains', 'maxContains', 'minProperties', 'maxProperties']) {
    const limit = schema[key]
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new Error('Invalid ' + key)
  }
  if (schema.nullable !== undefined) {
    if (typeof schema.nullable !== 'boolean' || !node.type) throw new Error('Invalid nullable')
    const types = Array.isArray(node.type) ? node.type : [node.type]
    if (schema.nullable && !types.includes('null')) node.type = [...types, 'null']
    if (!schema.nullable && types.includes('null')) throw new Error('Conflicting nullable')
  }
  if (node.pattern) limitPattern(node.pattern)
  for (const property of node.patternProperties ?? []) limitPattern(property.pattern)
}

function compileValidator(schema: Record<string, unknown> | boolean, draft: DraftName): SchemaNode {
  const key = canonicalJson(schema)
  const cached = cache.get(key)
  if (cached) return cached
  const root = compileSchema(schema, { drafts: [drafts[draft]], throwOnInvalidSchema: true, throwOnInvalidRef: true })
  for (const annotation of root.schemaAnnotations) {
    const { value } = annotation.data
    if (annotation.code === 'unknown-keyword-warning' && COMPATIBLE_KEYWORDS.has(String(value))) continue
    if (annotation.code === 'unknown-keyword-warning' || annotation.code === 'unknown-format-warning') {
      throw new Error(annotation.message)
    }
  }
  for (const node of new Set(Object.values(root.context.refs))) prepareNode(node)
  if (cache.size >= SCHEMA_CACHE_LIMIT) cache.clear()
  cache.set(key, root)
  return root
}

export interface DeclaredSchemaResult {
  valid: boolean
  declarationError?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Separate a broken declaration from arguments that merely do not match it. */
export function checkDeclaredSchema(schema: unknown, value: unknown): DeclaredSchemaResult {
  if (schema === undefined) return { valid: isJsonObject(value) }
  const draft = draftOf(schema)
  if (!draft) return { valid: false, declarationError: 'Unsupported schema draft' }
  if (typeof schema !== 'boolean' && !isJsonObject(schema)) {
    return { valid: false, declarationError: 'Schema must be an object or boolean' }
  }
  let validate: SchemaNode
  try {
    validate = compileValidator(schema, draft)
  } catch (error) {
    return { valid: false, declarationError: errorMessage(error) }
  }
  try {
    return { valid: validateWithinBudget(validate, value) }
  } catch {
    return { valid: false }
  }
}

export function matchesDeclaredSchema(schema: unknown, value: unknown): boolean {
  return checkDeclaredSchema(schema, value).valid
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isJsonObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'undefined'
}
