import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// Kimi Code's config.toml belongs to the user and Kimi edits it in place, so
// we change lines, never rewrite the file. Our tables go at its end, apart
// from default_model, which TOML wants above every table. Removing them takes
// out those lines alone. What making us the default replaced is kept in a
// comment in our provider table, so remove puts the file back as it was.

const savedNote = '# npx silkcompute remove puts back: '

interface Saved {
  /** The default_model line we filled in, when its value was empty. */
  default_model?: string
  /** The file had no line break at its end. */
  newline?: false
}

interface Entry {
  kind: 'blank' | 'comment' | 'header' | 'kv' | 'more'
  start: number
  /** Just past the line break. */
  end: number
  /** A header's table, or a key/value line's key. */
  path?: string[]
  /** The table a key/value line is in; null above the first header. */
  table?: string[] | null
}

interface Edit {
  start: number
  end: number
  text: string
}

export function addToKimi(original: string, models: Model[], primary: Model) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const before = scan(original)
  const ours = ourTables(before)
  // The first run's record stays, apart from what a new takeover records.
  const saved: Saved = { ...(ours.length ? savedIn(original, before, ours) : undefined) }
  let text = original
  // A file ending mid-line gets its break, which remove takes off again.
  if (!ours.length && text !== '' && !text.endsWith('\n')) {
    text += eol
    saved.newline = false
  }
  const entries = scan(text)
  const edits: Edit[] = []

  // Ours becomes the default when Kimi has none: no default_model, or an empty one.
  const chosen = alias(primary)
  const current = defaultEntry(entries)
  const value = current && stringValue(text, current)
  let isDefault = true
  if (!current) {
    edits.push({ ...insertionPoint(text, entries), text: `default_model = ${JSON.stringify(chosen)}${eol}` })
  } else if (value?.value === '') {
    saved.default_model = text.slice(current.start, current.end).replace(/\r?\n$/, '')
    edits.push({ start: value.start, end: value.end, text: JSON.stringify(chosen) })
  } else if (value?.value.startsWith(`${provider}/`)) {
    // Already ours: only a model no longer served moves to the new default.
    if (!models.some((model) => alias(model) === value.value)) {
      edits.push({ start: value.start, end: value.end, text: JSON.stringify(chosen) })
    }
  } else isDefault = false

  const block = [providerTable(saved), ...models.map(modelTable)].map((lines) => lines.join(eol) + eol).join(eol)
  const tables = ourTables(entries)
  if (tables.length) {
    // In place of our first table, so a re-run leaves the file as it was.
    edits.push({ ...span(entries, tables[0], false), text: block })
    for (const table of tables.slice(1)) edits.push({ ...span(entries, table, true), text: '' })
  } else {
    edits.push({ start: text.length, end: text.length, text: eol + block })
  }
  return { text: apply(text, edits), isDefault }
}

/** The text without our tables and default, put back as it was, or null when it has none. */
export function removeFromKimi(text: string) {
  const entries = scan(text)
  const tables = ourTables(entries)
  if (!tables.length) return null
  const saved = savedIn(text, entries, tables)
  const edits = tables.map((table) => ({ ...span(entries, table, true), text: '' }))
  const current = defaultEntry(entries)
  const value = current && stringValue(text, current)
  if (current && value?.value.startsWith(`${provider}/`)) {
    // Back to the empty value it had, else out, as Kimi does when a provider goes.
    const lineEnd = text.slice(current.start, current.end).match(/\r?\n$/)?.[0] ?? ''
    const line = saved?.default_model === undefined ? '' : saved.default_model + lineEnd
    edits.push({ start: current.start, end: current.end, text: line })
  }
  const result = apply(text, edits)
  return saved?.newline === false ? result.replace(/\r?\n$/, '') : result
}

const alias = (model: Model) => `${provider}/${model.id}`

function providerTable(saved: Saved) {
  return [
    `[providers.${provider}]`,
    ...(Object.keys(saved).length ? [savedNote + JSON.stringify(saved)] : []),
    'type = "openai"',
    'display_name = "Silk Compute"',
    `base_url = ${JSON.stringify(apiUrl)}`,
    'api_key_env = "SILK_API_KEY"',
  ]
}

function modelTable(model: Model) {
  // "none" turns reasoning off; Kimi sends it as the off effort.
  const efforts = model.efforts.filter((level) => level !== 'none')
  const capabilities = [...(efforts.length ? ['thinking'] : []), ...(model.images ? ['image_in'] : []), 'tool_use']
  const list = (values: string[]) => `[ ${values.map((value) => JSON.stringify(value)).join(', ')} ]`
  return [
    `[models.${JSON.stringify(alias(model))}]`,
    `provider = "${provider}"`,
    `model = ${JSON.stringify(model.id)}`,
    `display_name = ${JSON.stringify(model.label)}`,
    `max_context_size = ${model.context}`,
    `max_output_size = ${model.maxOutput}`,
    `capabilities = ${list(capabilities)}`,
    ...(efforts.length
      ? [
          `support_efforts = ${list(efforts)}`,
          `default_effort = ${JSON.stringify(efforts.includes('high') ? 'high' : efforts[0])}`,
          ...(model.efforts.includes('none') ? ['off_effort = "none"'] : []),
        ]
      : []),
  ]
}

/** Header indexes of our provider and model tables, and any tables under them. */
function ourTables(entries: Entry[]) {
  return entries.flatMap((entry, index) => {
    const [section, name] = entry.path ?? []
    const ours = (section === 'providers' && name === provider) || (section === 'models' && name?.startsWith(`${provider}/`))
    return entry.kind === 'header' && ours ? [index] : []
  })
}

/** A table from its header to its last value, with the blank line before it when asked. */
function span(entries: Entry[], header: number, withBlank: boolean) {
  let last = header
  for (let index = header + 1; index < entries.length && entries[index].kind !== 'header'; index++) {
    if (entries[index].kind === 'kv' || entries[index].kind === 'more') last = index
  }
  const blank = withBlank && entries[header - 1]?.kind === 'blank'
  return { start: entries[blank ? header - 1 : header].start, end: entries[last].end }
}

function savedIn(text: string, entries: Entry[], tables: number[]): Saved | undefined {
  const header = tables.find((index) => entries[index].path![0] === 'providers')
  if (header === undefined) return undefined
  const { start, end } = span(entries, header, false)
  const line = text.slice(start, end).split('\n').find((row) => row.trim().startsWith(savedNote))
  try {
    return line ? JSON.parse(line.trim().slice(savedNote.length)) : undefined
  } catch {
    return undefined
  }
}

const defaultEntry = (entries: Entry[]) =>
  entries.find((entry) => entry.kind === 'kv' && entry.table === null && entry.path!.join('.') === 'default_model')

/** Where a new top-level key goes: after the last one, else above the first table. */
function insertionPoint(text: string, entries: Entry[]) {
  const firstHeader = entries.findIndex((entry) => entry.kind === 'header')
  let lastKey = -1
  for (let index = 0; index < (firstHeader === -1 ? entries.length : firstHeader); index++) {
    if (entries[index].kind === 'kv') lastKey = index
  }
  if (lastKey !== -1) {
    let index = lastKey
    while (entries[index + 1]?.kind === 'more') index++
    return { start: entries[index].end, end: entries[index].end }
  }
  if (firstHeader === -1) return { start: text.length, end: text.length }
  // Above the comments that belong to the first table.
  let index = firstHeader
  while (entries[index - 1]?.kind === 'comment') index--
  return { start: entries[index].start, end: entries[index].start }
}

/** A key/value line's simple string value and where it sits, quotes included. */
function stringValue(text: string, entry: Entry) {
  const line = text.slice(entry.start, entry.end)
  const at = line.indexOf('=') + 1
  const match = /^\s*("(?:[^"\\\n]|\\.)*"|'[^'\n]*')/.exec(line.slice(at))
  if (!match) return null
  const quoted = match[1]
  const start = entry.start + at + match[0].length - quoted.length
  let value: string
  try {
    value = quoted.startsWith("'") ? quoted.slice(1, -1) : JSON.parse(quoted)
  } catch {
    return null
  }
  return { value, start, end: start + quoted.length }
}

function apply(text: string, edits: Edit[]) {
  return edits
    .map((edit, order) => ({ ...edit, order }))
    // Last first, so earlier offsets hold; at one spot, the first added ends up first.
    .sort((left, right) => right.start - left.start || right.end - left.end || right.order - left.order)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text)
}

/** The file's lines, each with what it holds, following values across lines. */
function scan(text: string): Entry[] {
  const entries: Entry[] = []
  const state = { multi: null as string | null, depth: 0 }
  let table: string[] | null = null
  for (let start = 0; start < text.length; ) {
    const breakAt = text.indexOf('\n', start)
    const end = breakAt === -1 ? text.length : breakAt + 1
    const line = text.slice(start, breakAt === -1 ? text.length : breakAt).replace(/\r$/, '')
    const trimmed = line.trim()
    if (state.multi || state.depth > 0) {
      scanValue(line, 0, state)
      entries.push({ kind: 'more', start, end })
    } else if (!trimmed) entries.push({ kind: 'blank', start, end })
    else if (trimmed.startsWith('#')) entries.push({ kind: 'comment', start, end })
    else if (trimmed.startsWith('[')) {
      const path = parseHeader(trimmed)
      if (path) table = path
      entries.push(path ? { kind: 'header', start, end, path } : { kind: 'comment', start, end })
    } else {
      const key = parseKey(line, line.length - line.trimStart().length)
      if (key && line[key.end] === '=') {
        scanValue(line, key.end + 1, state)
        entries.push({ kind: 'kv', start, end, path: key.keys, table })
      } else entries.push({ kind: 'comment', start, end })
    }
    start = end
  }
  return entries
}

function parseHeader(line: string) {
  const array = line.startsWith('[[')
  const key = parseKey(line, array ? 2 : 1)
  const close = array ? ']]' : ']'
  if (!key || !line.startsWith(close, key.end)) return null
  const rest = line.slice(key.end + close.length).trim()
  return rest === '' || rest.startsWith('#') ? key.keys : null
}

/** A dotted key from `at`: its parts, and where the text after it starts. */
function parseKey(line: string, at: number) {
  const keys: string[] = []
  let index = at
  for (;;) {
    while (line[index] === ' ' || line[index] === '\t') index++
    if (line[index] === '"') {
      const match = /^"(?:[^"\\]|\\.)*"/.exec(line.slice(index))
      if (!match) return null
      try {
        keys.push(JSON.parse(match[0]))
      } catch {
        keys.push(match[0].slice(1, -1))
      }
      index += match[0].length
    } else if (line[index] === "'") {
      const close = line.indexOf("'", index + 1)
      if (close === -1) return null
      keys.push(line.slice(index + 1, close))
      index = close + 1
    } else {
      const bare = /^[A-Za-z0-9_-]+/.exec(line.slice(index))?.[0]
      if (!bare) return null
      keys.push(bare)
      index += bare.length
    }
    while (line[index] === ' ' || line[index] === '\t') index++
    if (line[index] !== '.') return { keys, end: index }
    index++
  }
}

/** Follows a value through strings, arrays and inline tables, which may go on past the line. */
function scanValue(line: string, at: number, state: { multi: string | null; depth: number }) {
  let index = at
  while (index < line.length) {
    if (state.multi) {
      if (state.multi === '"""' && line[index] === '\\') index += 2
      else if (line.startsWith(state.multi, index)) {
        index += 3
        while (line[index] === state.multi[0]) index++
        state.multi = null
      } else index++
      continue
    }
    const char = line[index]
    if (char === '#') return
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      state.multi = line.slice(index, index + 3)
      index += 3
    } else if (char === '"') {
      index++
      while (index < line.length && line[index] !== '"') index += line[index] === '\\' ? 2 : 1
      index++
    } else if (char === "'") {
      const close = line.indexOf("'", index + 1)
      index = close === -1 ? line.length : close + 1
    } else {
      if (char === '[' || char === '{') state.depth++
      else if (char === ']' || char === '}') state.depth = Math.max(0, state.depth - 1)
      index++
    }
  }
}
