import { apiUrl, type Model } from '../models.js'

// Vibe layers config.toml over its own Mistral provider and models, joining
// providers by name and models by alias, so the file only needs ours. They go
// in one block at the end, between two marker lines, so a re-run replaces it
// and remove takes it out whole. The one line outside it is active_model, set
// when Vibe has no model of its own; when it replaces the user's line, that
// line is kept in a comment in the block to put back.

export const vibeProvider = 'silkcompute'
const begin = '# >>> silkcompute >>>'
const end = '# <<< silkcompute <<<'
const savedNote = '# npx silkcompute remove puts back: '

interface Edit {
  start: number
  end: number
  text: string
}

/** One TOML statement: a table header or a key's line(s). */
interface Statement {
  start: number
  end: number
  table?: string[]
  array?: boolean
  key?: string[]
  value?: { start: number; end: number }
}

export function addToVibe(text: string, models: Model[], primary: Model) {
  const old = findBlock(text)
  let saved = old ? savedIn(text.slice(old.start, old.end)) : undefined
  // Our tables left without their markers, as when the file was rewritten.
  const strays = old ? [] : ourTables(text)
  const kept = apply(text, [...(old ? [{ ...old, text: '' }] : []), ...strays.map((range) => ({ ...range, text: '' }))])
  const statements = scan(kept)
  for (const statement of statements) {
    if (statement.table) break
    const name = statement.key?.[0]
    if (name === 'providers' || name === 'models') {
      throw new Error(`${name} in config.toml are written on a single line. Split them into separate [[${name}]] sections, then run this again.`)
    }
  }
  const mapped = statements.some((statement) => statement.table?.[0] === 'models' && !statement.array)

  // Ours becomes the default when Vibe has no model of its own: no active_model, or an empty one.
  const aliases = new Set([...models.map((model) => model.id), ...(old ? aliasesIn(text.slice(old.start, old.end)) : [])])
  const active = activeModel(kept, statements)
  const current = active ? stringValue(kept, active) : null
  const edits: Edit[] = []
  const line = `active_model = ${JSON.stringify(primary.id)}\n`
  let isDefault = true
  if (!active) edits.push({ start: 0, end: 0, text: line })
  else if (current === '') {
    saved = { active_model: kept.slice(active.start, active.end) }
    edits.push({ start: active.start, end: active.end, text: line })
  } else if (current !== null && aliases.has(current)) {
    // Ours already: the user's pick stays while it is still served.
    if (!models.some((model) => model.id === current)) edits.push({ start: active.start, end: active.end, text: line })
  } else isDefault = false

  const block = [begin, ...(saved ? [savedNote + JSON.stringify(saved)] : []), ...tables(models, mapped), end].join('\n') + '\n'
  let next = apply(kept, edits)
  if (old && !strays.length) {
    // In place, as the first run left it.
    const at = old.start + (next.length - kept.length)
    next = next.slice(0, at) + (at > 0 ? '\n' : '') + block + next.slice(at)
  } else next = next + (next === '' ? '' : '\n') + block
  return { text: next, isDefault }
}

/** The text without our provider and models, put back as it was, or null when it has none. */
export function removeFromVibe(text: string) {
  const old = findBlock(text)
  const strays = old ? [] : ourTables(text)
  if (!old && !strays.length) return null
  const saved = old ? savedIn(text.slice(old.start, old.end)) : undefined
  const aliases = new Set(old ? aliasesIn(text.slice(old.start, old.end)) : strays.flatMap((range) => aliasesIn(text.slice(range.start, range.end))))
  const kept = apply(text, [...(old ? [old] : strays).map((range) => ({ ...range, text: '' }))])
  const active = activeModel(kept, scan(kept))
  const current = active ? stringValue(kept, active) : null
  if (!active || current === null || !aliases.has(current)) return kept
  return apply(kept, [{ start: active.start, end: active.end, text: saved?.active_model ?? '' }])
}

function tables(models: Model[], mapped: boolean) {
  const provider = [
    '[[providers]]',
    `name = "${vibeProvider}"`,
    `api_base = ${JSON.stringify(`${apiUrl}/v1`)}`,
    'api_key_env_var = "SILK_API_KEY"',
    'api_style = "openai"',
    'backend = "generic"',
  ]
  const entries = models.map((model) => [
    '',
    // Models written as [models.<alias>] tables can't take [[models]] after them.
    mapped ? `[models.${JSON.stringify(model.id)}]` : '[[models]]',
    `name = ${JSON.stringify(model.id)}`,
    `provider = "${vibeProvider}"`,
    ...(mapped ? [] : [`alias = ${JSON.stringify(model.id)}`]),
    `display_name = ${JSON.stringify(model.label)}`,
    // Vibe sends its levels as reasoning_effort, "off" as "none".
    `thinking_levels = [${model.efforts.map((level) => JSON.stringify(level === 'none' ? 'off' : level)).join(', ')}]`,
    `supports_images = ${model.images}`,
    `max_context_length = ${model.context}`,
    `max_output_tokens = ${model.maxOutput}`,
    ...(model.price
      ? [
          `input_price = ${number(model.price.input)}`,
          `output_price = ${number(model.price.output)}`,
          `cached_input_price = ${number(model.price.cachedInput)}`,
        ]
      : []),
  ])
  return [...provider, ...entries.flat()]
}

const number = (value: number) => (Number.isFinite(value) ? String(value) : '0')

/** Our block, from its first marker line to past its last, with the line break added before it. */
function findBlock(text: string) {
  const from = lineIndex(text, begin)
  if (from === -1) return null
  const to = lineIndex(text, end, from)
  if (to === -1) return null
  const start = from > 0 && text[from - 1] === '\n' ? from - 1 : from
  return { start, end: Math.min(text.length, to + end.length + 1) }
}

/** Where a whole line holding just `line` starts, or -1. */
function lineIndex(text: string, line: string, from = 0) {
  for (let at = text.indexOf(line, from); at !== -1; at = text.indexOf(line, at + 1)) {
    const after = at + line.length
    if ((at === 0 || text[at - 1] === '\n') && (after === text.length || text[after] === '\n')) return at
  }
  return -1
}

function savedIn(block: string): { active_model: string } | undefined {
  const line = block.split('\n').find((row) => row.startsWith(savedNote))
  try {
    return line ? JSON.parse(line.slice(savedNote.length)) : undefined
  } catch {
    return undefined
  }
}

/** The model aliases a stretch of our tables names. */
function aliasesIn(text: string) {
  const found: string[] = []
  for (const statement of scan(text)) {
    if (statement.table?.[0] === 'models' && statement.table.length === 2) found.push(statement.table[1])
    if (statement.key?.length === 1 && ['name', 'alias'].includes(statement.key[0])) {
      const value = stringValue(text, statement)
      if (value) found.push(value)
    }
  }
  return found
}

/** Our provider's and models' tables, found by what they say. */
function ourTables(text: string) {
  const statements = scan(text)
  const ranges: { start: number; end: number }[] = []
  statements.forEach((statement, index) => {
    const name = statement.table?.[0]
    if (name !== 'providers' && name !== 'models') return
    const next = statements.slice(index + 1).find((later) => later.table)
    const body = statements.slice(index + 1, next ? statements.indexOf(next) : undefined)
    const field = name === 'providers' ? 'name' : 'provider'
    const ours = body.some((line) => line.key?.length === 1 && line.key[0] === field && stringValue(text, line) === vibeProvider)
    if (ours) ranges.push({ start: statement.start, end: next ? next.start : text.length })
  })
  return ranges
}

/** The top-level active_model line, before any table. */
function activeModel(text: string, statements: Statement[]) {
  for (const statement of statements) {
    if (statement.table) return undefined
    if (statement.key?.length === 1 && statement.key[0] === 'active_model') return statement
  }
  return undefined
}

/** A statement's value when it is one plain string, else null. */
function stringValue(text: string, statement: Statement) {
  if (!statement.value) return null
  const raw = text.slice(statement.value.start, statement.value.end)
  if (/^'[^'\n]*'$/.test(raw)) return raw.slice(1, -1)
  if (/^"([^"\\\n]|\\.)*"$/.test(raw)) {
    try {
      return JSON.parse(raw) as string
    } catch {
      return null
    }
  }
  return null
}

/**
 * The file's statements in order: headers and key/value pairs, each from the
 * start of its line to past its last line, strings and arrays that span lines
 * included. Comments and blank lines are left out.
 */
function scan(text: string): Statement[] {
  const statements: Statement[] = []
  let at = 0
  while (at < text.length) {
    const start = at
    while (text[at] === ' ' || text[at] === '\t') at++
    if (at >= text.length) break
    const char = text[at]
    if (char === '\n' || char === '\r' || char === '#') {
      at = lineEnd(text, at)
      continue
    }
    if (char === '[') {
      const array = text[at + 1] === '['
      const key = readKey(text, at + (array ? 2 : 1))
      at = lineEnd(text, key.end)
      statements.push({ start, end: at, table: key.path, array })
      continue
    }
    const key = readKey(text, at)
    let cursor = key.end
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor++
    if (text[cursor] !== '=') {
      at = lineEnd(text, at)
      continue
    }
    cursor++
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor++
    const value = readValue(text, cursor)
    at = lineEnd(text, value.stop)
    statements.push({ start, end: at, key: key.path, value: { start: cursor, end: value.end } })
  }
  return statements
}

/** A dotted key: bare, "basic" or 'literal' parts. */
function readKey(text: string, from: number) {
  const path: string[] = []
  let at = from
  for (;;) {
    while (text[at] === ' ' || text[at] === '\t') at++
    if (text[at] === '"') {
      const close = closeBasic(text, at + 1)
      try {
        path.push(JSON.parse(text.slice(at, close)))
      } catch {
        path.push(text.slice(at + 1, close - 1))
      }
      at = close
    } else if (text[at] === "'") {
      const close = text.indexOf("'", at + 1)
      const stop = close === -1 ? text.length : close + 1
      path.push(text.slice(at + 1, stop - 1))
      at = stop
    } else {
      const begin = at
      while (at < text.length && /[A-Za-z0-9_-]/.test(text[at])) at++
      path.push(text.slice(begin, at))
    }
    let next = at
    while (text[next] === ' ' || text[next] === '\t') next++
    if (text[next] !== '.') return { path, end: at }
    at = next + 1
  }
}

/** Past a value, through strings and brackets that span lines; `end` leaves out a trailing comment. */
function readValue(text: string, from: number) {
  let at = from
  let end = from
  let depth = 0
  while (at < text.length) {
    const char = text[at]
    if (char === '\n' && depth === 0) break
    if (char === '#') {
      const close = text.indexOf('\n', at)
      at = close === -1 ? text.length : close
      if (depth === 0) break
      continue
    }
    if (text.startsWith('"""', at) || text.startsWith("'''", at)) {
      const quote = text.slice(at, at + 3)
      let close = at + 3
      for (;;) {
        close = text.indexOf(quote, close)
        if (close === -1 || quote === "'''" || !escaped(text, close)) break
        close++
      }
      at = close === -1 ? text.length : close + 3
      while (text[at] === quote[0]) at++
      end = at
      continue
    }
    if (char === '"') {
      at = end = closeBasic(text, at + 1)
      continue
    }
    if (char === "'") {
      const close = text.indexOf("'", at + 1)
      at = end = close === -1 ? text.length : close + 1
      continue
    }
    if (char === '[' || char === '{') depth++
    else if (char === ']' || char === '}') depth--
    at++
    if (!/\s/.test(char)) end = at
  }
  return { end, stop: at }
}

/** Past the quote closing a "basic" string whose first character is at `from`. */
function closeBasic(text: string, from: number) {
  for (let at = from; at < text.length; at++) {
    if (text[at] === '\\') at++
    else if (text[at] === '"' || text[at] === '\n') return at + 1
  }
  return text.length
}

function escaped(text: string, at: number) {
  let count = 0
  while (text[at - 1 - count] === '\\') count++
  return count % 2 === 1
}

/** Just past the line holding `at`, its newline included. */
function lineEnd(text: string, at: number) {
  const end = text.indexOf('\n', at)
  return end === -1 ? text.length : end + 1
}

function apply(text: string, edits: Edit[]) {
  return [...edits]
    .sort((left, right) => right.start - left.start || right.end - left.end)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text)
}
