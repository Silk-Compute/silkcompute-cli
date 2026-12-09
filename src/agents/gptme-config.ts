import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// gptme's config.toml is the user's, and gptme saves it back with tomlkit,
// which keeps comments. So we change lines, never rewrite the file. Our
// provider goes in one marked block at the end, unless the file says
// `providers = []`, as gptme writes it on first start: then ours goes in that
// list, which remove empties again. Making ours the default adds a marked
// line under [models] and one under [env], or those tables in our block when
// the file has none. Removing us takes out exactly those lines.

const begin = '# >>> silkcompute >>>'
const end = '# <<< silkcompute <<<'
const savedNote = '# npx silkcompute remove puts back: '
/** Ends the lines we add to the user's own tables. */
const marker = '# added by npx silkcompute'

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

/** gptme's name for one of our models. */
export const gptmeName = (model: Model) => `${provider}/${model.id}`

/** What a config file sets that decides gptme's model: [models].default and the [env] values. */
export function gptmeSettings(text: string) {
  const entries = scan(text)
  const value = (table: string, key: string) => {
    const entry = entries.find(
      (item) =>
        item.kind === 'kv' &&
        ((item.table?.join('.') === table && item.path!.join('.') === key) ||
          (item.table === null && item.path!.join('.') === `${table}.${key}`)),
    )
    return entry ? (stringValue(text, entry)?.value ?? '') : ''
  }
  const env: Record<string, string> = {}
  for (const entry of entries) {
    if (entry.kind !== 'kv') continue
    const key = entry.table?.join('.') === 'env' ? entry.path! : entry.table === null && entry.path![0] === 'env' ? entry.path!.slice(1) : null
    if (key?.length === 1) env[key[0]] = stringValue(text, entry)?.value ?? ''
  }
  return { model: value('models', 'default') || env.MODEL || '', env }
}

/**
 * The text with our provider added, and ours made the default when
 * `takeOver`, with the tool-call format too unless the user has set one.
 */
export function addToGptme(original: string, primary: Model, takeOver: boolean, toolCalls: boolean) {
  const base = removeFromGptme(original) ?? original
  const eol = base.includes('\r\n') ? '\r\n' : '\n'
  const entries = scan(base)
  const edits: Edit[] = []
  const block: string[] = []
  const saved: { newline?: false } = {}
  let text = base
  if (text !== '' && !text.endsWith('\n')) {
    text += eol
    saved.newline = false
  }

  const fields = { name: provider, base_url: `${apiUrl}/v1`, api_key_env: 'SILK_API_KEY', default_model: primary.id }
  const pairs = Object.entries(fields).map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
  const list = entries.find((entry) => entry.kind === 'kv' && entry.table === null && entry.path!.join('.') === 'providers')
  if (list) {
    // `providers = []`, as gptme writes the file when it has none: ours goes in that list.
    const { start, end: stop } = valueLines(entries, list)
    const line = base.slice(start, stop)
    const ending = line.match(/\r?\n$/)?.[0] ?? ''
    if (!/^\s*providers\s*=\s*\[\s*\]\s*(#.*)?$/.test(line.slice(0, line.length - ending.length))) {
      throw new Error('providers are written on a single line, so it was skipped. Put each provider in its own section and run this again.')
    }
    const kept = line.slice(0, line.length - ending.length)
    const inline = ['providers = [', `  ${savedNote}${JSON.stringify(kept)}`, `  { ${pairs.join(', ')} },`, ']']
    edits.push({ start, end: stop, text: inline.join(eol) + ending })
  } else block.push('[[providers]]', ...pairs)

  /** Adds a line to one of the user's tables, else to that table in our block; false where neither can be. */
  const setIn = (table: string, line: string) => {
    const header = entries.find((entry) => entry.kind === 'header' && entry.path!.join('.') === table && !isArray(base, entry))
    if (header) {
      const at = header.end === base.length && saved.newline === false ? text.length : header.end
      edits.push({ start: at, end: at, text: line + eol })
      return true
    }
    // A table can't be added where the file sets it some other way.
    const elsewhere = entries.some(
      (entry) =>
        (entry.kind === 'kv' && entry.table === null && entry.path![0] === table) ||
        (entry.kind === 'header' && entry.path!.join('.') === table),
    )
    if (elsewhere) return false
    block.push(...(block.length ? [''] : []), `[${table}]`, line)
    return true
  }
  const isDefault = takeOver && setIn('models', `default = ${JSON.stringify(gptmeName(primary))} ${marker}`)
  // gptme sends a provider of the config's tools as text unless told to use
  // the API's tool calls, and then waits for the model to stop writing after
  // each one. As the default, ours sets the tool-call format for every model,
  // as gptme's own providers already default to.
  const toolFormat = isDefault && toolCalls && setIn('env', `TOOL_FORMAT = "tool" ${marker}`)

  const result = apply(text, edits)
  if (!block.length && !Object.keys(saved).length) return { text: result, isDefault, toolFormat }
  const lines = [begin, ...(Object.keys(saved).length ? [savedNote + JSON.stringify(saved)] : []), ...block, end]
  return { text: result + (result === '' ? '' : eol) + lines.join(eol) + eol, isDefault, toolFormat }
}

/** The text without our provider and default, put back as it was, or null when it has none. */
export function removeFromGptme(text: string) {
  const entries = scan(text)
  const edits: Edit[] = []
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  let saved: { newline?: false } = {}

  const first = entries.findIndex((entry) => entry.kind === 'comment' && lineText(text, entry) === begin)
  const last = entries.findIndex((entry, index) => index > first && entry.kind === 'comment' && lineText(text, entry) === end)
  if (first !== -1 && last !== -1) {
    const note = entries.slice(first, last).find((entry) => lineText(text, entry).startsWith(savedNote))
    if (note) saved = parseSaved(lineText(text, note).slice(savedNote.length)) ?? {}
    // With the line break we put before the block.
    const start = Math.max(entries[first].start - eol.length, 0)
    edits.push({ start, end: entries[last].end, text: '' })
  }

  const list = entries.find((entry) => entry.kind === 'kv' && entry.table === null && entry.path!.join('.') === 'providers')
  if (list) {
    const { start, end: stop } = valueLines(entries, list)
    const lines = text.slice(start, stop)
    const note = lines.split('\n').map((line) => line.replace(/\r$/, '').trim()).find((line) => line.startsWith(savedNote))
    const original = note === undefined ? undefined : parseSaved(note.slice(savedNote.length))
    if (typeof original === 'string') edits.push({ start, end: stop, text: original + (lines.match(/\r?\n$/)?.[0] ?? '') })
  }

  // The lines we added to the user's own tables.
  for (const [index, entry] of entries.entries()) {
    const inBlock = first !== -1 && index > first && index < last
    if (entry.kind === 'kv' && !inBlock && text.slice(entry.start, entry.end).trimEnd().endsWith(marker)) {
      edits.push({ start: entry.start, end: entry.end, text: '' })
    }
  }

  if (!edits.length) return null
  const result = apply(text, edits)
  return saved.newline === false && result.endsWith(eol) ? result.slice(0, -eol.length) : result
}

const isArray = (text: string, entry: Entry) => text.slice(entry.start, entry.end).trim().startsWith('[[')

const lineText = (text: string, entry: Entry) => text.slice(entry.start, entry.end).trim()

function parseSaved(json: string) {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

/** A key/value line and the lines its value goes on to. */
function valueLines(entries: Entry[], entry: Entry) {
  let index = entries.indexOf(entry)
  while (entries[index + 1]?.kind === 'more') index++
  return { start: entry.start, end: entries[index].end }
}

/** A key/value line's simple string value and where it sits, quotes included. */
function stringValue(text: string, entry: Entry) {
  const line = text.slice(entry.start, entry.end)
  const at = line.indexOf('=') + 1
  const match = /^\s*("(?:[^"\\\n]|\\.)*"|'[^'\n]*')/.exec(line.slice(at))
  if (!match) return null
  const quoted = match[1]
  try {
    return { value: quoted.startsWith("'") ? quoted.slice(1, -1) : (JSON.parse(quoted) as string) }
  } catch {
    return null
  }
}

function apply(text: string, edits: Edit[]) {
  return [...edits]
    .sort((left, right) => right.start - left.start || right.end - left.end)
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
