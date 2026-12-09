import { isMap, isScalar, parseDocument, type Pair } from 'yaml'

import { apiUrl, type Model } from '../models.js'

// Hermes's config.yaml is long and full of comments, and a YAML library
// reflows them when it writes the file back. So the parsed file only says
// where things are, and the edits change those lines alone. What making us
// the default replaces is kept in a comment in our block, so removing us puts
// the file back as it was.

export const hermesProvider = 'custom:silkcompute'
const savedNote = '# npx silkcompute remove puts back: '

interface Edit {
  start: number
  end: number
  text: string
}

type Item = Pair<any, any>

/** A line taken out, and the line it came after, to put it back in its place. */
interface Taken {
  text: string
  after: string
}

/** How to undo making us the default: each part's original text. */
interface Saved {
  /** "section" when we added the model section; else its values (null for keys we added) and the lines we took out. */
  model?: 'section' | { pair: string } | { values: Record<string, string | null>; lines: Taken[] }
  /** "section" or "line" when we added it; else its value. */
  children?: 'section' | 'line' | { value: string }
  /** The providers section, when it was empty or on one line and we wrote it out. */
  providers?: string
}

export function addToHermes(text: string, models: Model[], primary: Model) {
  const root = parseDocument(text).contents
  const edits: Edit[] = []
  const sections: string[][] = []

  const model = find(root, 'model')
  const current = model?.value
  const chosen = isMap(current)
    ? String(find(current, 'provider')?.value?.value ?? '')
    : isScalar(current) && current.value != null && current.value !== ''
      ? 'set'
      : ''
  // Ours becomes the default when Hermes has none of its own: no model
  // section, or the "auto" a fresh install seeds.
  const isDefault = ['', 'auto', hermesProvider].includes(chosen)
  const providers = find(root, 'providers')
  const ours = providers && find(providers.value, 'silkcompute')
  // The first run's record stays, apart from what a new takeover records.
  const previous = ours ? savedIn(text, ours) : undefined
  let saved = previous

  if (isDefault && chosen !== hermesProvider) {
    saved = { providers: previous?.providers }
    const settings: Record<string, string> = { provider: hermesProvider, default: primary.id }
    if (!model) {
      sections.push(['model:', `  provider: ${hermesProvider}`, `  default: ${primary.id}`])
      saved.model = 'section'
    } else if (!isMap(current) || current.flow) {
      const { start, end } = pairLines(text, model)
      saved.model = { pair: text.slice(start, end) }
      const kept = Object.entries({ ...(isMap(current) ? current.toJSON() : {}), ...settings })
        .filter(([key]) => key !== 'base_url' && key !== 'api_key')
        .map(([key, value]) => `  ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      edits.push(replaceLines(text, model, ['model:', ...kept]))
    } else {
      const values: Record<string, string | null> = {}
      const missing: string[] = []
      for (const [key, value] of Object.entries({ ...settings, ...(find(current, 'model') ? { model: primary.id } : {}) })) {
        const item = find(current, key)
        values[key] = item ? valueText(text, item) : null
        if (item) edits.push(setValue(text, item, value))
        else missing.push(`${key}: ${value}`)
      }
      // The endpoint and key of the provider it had would otherwise get our requests.
      const lines: Taken[] = []
      for (const key of ['base_url', 'api_key']) {
        const item = find(current, key)
        if (!item) continue
        const { start, end } = pairLines(text, item)
        lines.push({ text: text.slice(start, end), after: text.slice(lineStart(text, start - 1), start) })
        edits.push({ start, end, text: '' })
      }
      if (missing.length) edits.push(addLines(text, current, missing))
      saved.model = { values, lines }
    }

    // Subagents run at once; this keeps them under the account's limit.
    const delegation = find(root, 'delegation')
    const children = delegation && find(delegation.value, 'max_concurrent_children')
    if (!delegation) {
      sections.push(['delegation:', '  max_concurrent_children: 7'])
      saved.children = 'section'
    } else if (children && !(Number(children.value?.value) <= 7)) {
      saved.children = { value: valueText(text, children) }
      edits.push(setValue(text, children, 7))
    } else if (!children && isMap(delegation.value) && !delegation.value.flow && delegation.value.items.length) {
      edits.push(addLines(text, delegation.value, ['max_concurrent_children: 7']))
      saved.children = 'line'
    }
  } else if (isDefault) {
    // Already ours: only the model may have changed.
    for (const key of ['default', 'model']) {
      const item = isMap(current) && find(current, key)
      if (item) edits.push(setValue(text, item, primary.id))
    }
  }

  const entry = [
    'silkcompute:',
    ...(saved ? [`  ${savedNote}${JSON.stringify(saved)}`] : []),
    '  name: Silk Compute',
    `  api: ${apiUrl}`,
    '  key_env: SILK_API_KEY',
    '  transport: chat_completions',
    `  default_model: ${primary.id}`,
    '  models:',
    ...models.map((model) => `    ${model.id}: {context_length: ${model.context}}`),
  ]
  if (!providers) sections.unshift(['providers:', ...indent(entry, '  ')])
  else if (ours && !providers.value.flow) edits.push(replaceLines(text, ours, entry))
  else if (isMap(providers.value) && !providers.value.flow && providers.value.items.length) {
    edits.push(addLines(text, providers.value, entry))
  } else {
    // An empty or one-line section: the user's providers written out, then ours.
    const { start, end } = pairLines(text, providers)
    saved = { ...saved, providers: text.slice(start, end) }
    entry.splice(1, entry[1].includes(savedNote) ? 1 : 0, `  ${savedNote}${JSON.stringify(saved)}`)
    const others = Object.entries(isMap(providers.value) ? providers.value.toJSON() : {})
      .filter(([key]) => key !== 'silkcompute')
      .flatMap(([key, value]) => [`  ${key}:`, ...Object.entries(value ?? {}).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`)])
    edits.push(replaceLines(text, providers, ['providers:', ...others, ...indent(entry, '  ')]))
  }

  return { text: append(apply(text, edits), sections), isDefault }
}

/** The text without our provider, put back as it was, or null when it has none. */
export function removeFromHermes(text: string) {
  const root = parseDocument(text).contents
  const providers = find(root, 'providers')
  const ours = providers && find(providers.value, 'silkcompute')
  if (!ours) return null
  const saved = savedIn(text, ours)
  const edits: Edit[] = []
  const alone = isMap(providers.value) && providers.value.items.length === 1
  if (saved?.providers) {
    const { silkcompute, ...others } = providers.value.toJSON()
    // Put back as it was unless the user has added providers since.
    const before = parseDocument(saved.providers).toJS()?.providers ?? {}
    const same = JSON.stringify(Object.keys(others).sort()) === JSON.stringify(Object.keys(before).sort())
    edits.push(same ? { ...pairLines(text, providers), text: saved.providers } : dropLines(text, ours))
  } else edits.push(dropLines(text, alone ? providers : ours))

  const model = find(root, 'model')
  const current = model?.value
  if (model && isMap(current) && find(current, 'provider')?.value?.value === hermesProvider) {
    const record = saved?.model
    if (record === 'section') edits.push(dropLines(text, model))
    else if (record && 'pair' in record) edits.push({ ...pairLines(text, model), text: record.pair })
    else if (record) {
      for (const [key, value] of Object.entries(record.values)) {
        const item = find(current, key)
        if (item) edits.push(value === null ? dropLines(text, item) : { ...valueRange(text, item), text: value })
      }
      // Back after the line it followed, which may be a comment past the section's last value.
      const items = (root as { items: Item[] }).items
      const next = items[items.indexOf(model) + 1]
      const limit = next ? lineStart(text, next.key.range[0]) : text.length
      for (const line of record.lines) {
        const after = line.after.trim() ? text.indexOf(line.after, model.key.range[0]) : -1
        const at = after !== -1 && after < limit ? after + line.after.length : lineEnd(text, Math.max(current.range![1] - 1, 0))
        edits.push({ start: at, end: at, text: line.text })
      }
    } else {
      // Added before records were kept: back to Hermes's own choice.
      edits.push(setValue(text, find(current, 'provider')!, 'auto'))
      for (const key of ['default', 'model']) {
        const item = find(current, key)
        if (item) edits.push(dropLines(text, item))
      }
    }

    const delegation = find(root, 'delegation')
    const children = delegation && find(delegation.value, 'max_concurrent_children')
    const was = saved?.children
    if (children && was) {
      const only = isMap(delegation.value) && delegation.value.items.length === 1
      if (was === 'section' && only) edits.push(dropLines(text, delegation))
      else if (was === 'section' || was === 'line') edits.push(dropLines(text, children))
      else edits.push({ ...valueRange(text, children), text: was.value })
    }
  }
  return apply(text, edits)
}

function find(map: unknown, key: string): Item | undefined {
  return isMap(map) ? (map.items as Item[]).find((item) => isScalar(item.key) && item.key.value === key) : undefined
}

function savedIn(text: string, item: Item): Saved | undefined {
  const { start, end } = pairLines(text, item)
  const line = text.slice(start, end).split('\n').find((row) => row.trim().startsWith(savedNote))
  try {
    return line ? JSON.parse(line.trim().slice(savedNote.length)) : undefined
  } catch {
    return undefined
  }
}

const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1

/** Just past the line holding `at`, its newline included. */
function lineEnd(text: string, at: number) {
  const end = text.indexOf('\n', at)
  return end === -1 ? text.length : end + 1
}

/** A key's line through its value's last line. */
function pairLines(text: string, item: Item) {
  const keyEnd = item.key.range[1]
  const valueEnd = item.value?.range?.[1] ?? keyEnd
  return { start: lineStart(text, item.key.range[0]), end: lineEnd(text, Math.max(valueEnd - 1, keyEnd)) }
}

/** A pair's lines taken out, with the blank line before it when one would be left doubled. */
function dropLines(text: string, item: Item): Edit {
  let { start, end } = pairLines(text, item)
  if (text.slice(start - 2, start) === '\n\n' && (end === text.length || text[end] === '\n')) start -= 1
  return { start, end, text: '' }
}

/** Where a scalar value sits, or the rest of its key's line when it has none. */
function valueRange(text: string, item: Item) {
  const node = item.value
  if (isScalar(node) && node.range && node.range[1] > node.range[0]) return { start: node.range[0], end: node.range[1] }
  const at = item.key.range[1] + 1
  return { start: at, end: at }
}

const valueText = (text: string, item: Item) => {
  const { start, end } = valueRange(text, item)
  return text.slice(start, end)
}

const keyIndent = (text: string, item: Item) => text.slice(lineStart(text, item.key.range[0]), item.key.range[0])
const indent = (lines: string[], prefix: string) => lines.map((line) => prefix + line)

function replaceLines(text: string, item: Item, lines: string[]): Edit {
  return { ...pairLines(text, item), text: indent(lines, keyIndent(text, item)).join('\n') + '\n' }
}

/** Lines added after a block map's last item, at its items' indent. */
function addLines(text: string, map: { items: Item[]; range?: [number, number, number] | null }, lines: string[]): Edit {
  const at = lineEnd(text, Math.max(map.range![1] - 1, 0))
  const prefix = keyIndent(text, map.items[0])
  const before = at > 0 && text[at - 1] !== '\n' ? '\n' : ''
  return { start: at, end: at, text: before + indent(lines, prefix).join('\n') + '\n' }
}

/** A scalar value set in place, keeping its quotes and any comment after it. */
function setValue(text: string, item: Item, value: string | number): Edit {
  const { start, end } = valueRange(text, item)
  const quote = text[start]
  const written =
    typeof value === 'number' ? String(value) : quote === '"' ? JSON.stringify(value) : quote === "'" ? `'${value}'` : value
  return start === end ? { start, end, text: ` ${written}` } : { start, end, text: written }
}

function apply(text: string, edits: Edit[]) {
  return [...edits]
    // Last first, so earlier offsets hold; at one spot, a replacement before an insertion.
    .sort((left, right) => right.start - left.start || right.end - left.end)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text)
}

function append(text: string, sections: string[][]) {
  if (!sections.length) return text
  const gap = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  return text + gap + sections.map((lines) => lines.join('\n') + '\n').join('\n')
}
