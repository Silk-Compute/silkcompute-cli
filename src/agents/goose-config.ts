import { isMap, isScalar, parseDocument, type Pair } from 'yaml'

import type { Model } from '../models.js'
import { provider } from './shared.js'

// Goose writes config.yaml itself, so the edits only add or take out our
// lines and leave the rest of the file as it is. When making us the default
// has to replace something, the original goes in a comment in our entry, so
// removing us puts the file back as it was. (Helpers copied from
// hermes-config.ts, which doesn't export them.)

const savedNote = '# npx silkcompute remove puts back: '

interface Edit {
  start: number
  end: number
  text: string
}

type Item = Pair<any, any>

/** The original lines making us the default replaced. */
interface Saved {
  /** An active_provider line with no value. */
  active?: string
  /** A providers section that was empty or on one line. */
  providers?: string
  /** The file had no newline at its end, so ours came after one we added. */
  end?: boolean
}

/**
 * Makes ours the default when Goose has none of its own; once ours, only a
 * model no longer served changes. Otherwise the file stays as it is.
 */
export function addToGoose(text: string, models: Model[], primary: Model) {
  const root = parseDocument(text).contents
  const active = find(root, 'active_provider')
  // Before active_provider, Goose kept the choice in GOOSE_PROVIDER.
  const chosen = scalar(active) || scalar(find(root, 'GOOSE_PROVIDER'))
  if (chosen && chosen !== provider) return { text, isDefault: false }

  const providers = find(root, 'providers')
  const ours = providers && find(providers.value, provider)
  const model = ours && find(ours.value, 'model')
  if (chosen === provider && model) {
    const served = models.some((entry) => entry.id === scalar(model))
    return { text: served ? text : apply(text, [setValue(text, model, primary.id)]), isDefault: true }
  }

  const edits: Edit[] = []
  const lines: string[] = []
  const saved: Saved = ours ? (savedIn(text, ours) ?? {}) : {}
  if (text && !text.endsWith('\n')) saved.end = true
  if (!active) lines.push(`active_provider: ${provider}`)
  else if (chosen !== provider) {
    saved.active = pairText(text, active)
    edits.push(replaceLines(text, active, [`active_provider: ${provider}`]))
  }

  const entry = [`${provider}:`, '  enabled: true', `  model: ${primary.id}`, '  configured: true']
  const withNote = () => (Object.keys(saved).length ? [entry[0], `  ${savedNote}${JSON.stringify(saved)}`, ...entry.slice(1)] : entry)
  if (!providers) lines.push('providers:', ...indent(withNote(), '  '))
  else if (isMap(providers.value) && !providers.value.flow && providers.value.items.length) {
    edits.push(ours ? replaceLines(text, ours, withNote()) : addLines(text, providers.value, withNote()))
  } else {
    // An empty or one-line section: the user's providers written out, then ours.
    saved.providers = pairText(text, providers)
    const others = Object.entries(isMap(providers.value) ? providers.value.toJSON() : {})
      .filter(([key]) => key !== provider)
      .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`)
    edits.push(replaceLines(text, providers, ['providers:', ...others, ...indent(withNote(), '  ')]))
  }

  let next = apply(text, edits)
  if (lines.length) next += (next && !next.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n'
  return { text: next, isDefault: true }
}

/** The text without our default and entry, put back as it was, or null when it has neither. */
export function removeFromGoose(text: string) {
  const root = parseDocument(text).contents
  const active = find(root, 'active_provider')
  const providers = find(root, 'providers')
  const ours = providers && find(providers.value, provider)
  const activeOurs = scalar(active) === provider
  if (!ours && !activeOurs) return null

  const saved = ours ? savedIn(text, ours) : undefined
  const edits: Edit[] = []
  if (activeOurs) edits.push(saved?.active ? { ...pairLines(text, active!), text: saved.active } : dropLines(text, active!))
  if (ours) {
    const others = Object.keys(providers.value.toJSON()).filter((key) => key !== provider)
    if (saved?.providers) {
      // Put back as it was unless the user has added providers since.
      const before = parseDocument(saved.providers).toJS()?.providers ?? {}
      const same = JSON.stringify(others.sort()) === JSON.stringify(Object.keys(before).sort())
      edits.push(same ? { ...pairLines(text, providers), text: saved.providers } : dropLines(text, ours))
    } else edits.push(dropLines(text, others.length ? ours : providers))
  }
  const left = apply(text, edits)
  return saved?.end && left.endsWith('\n') ? left.slice(0, -1) : left
}

function find(map: unknown, key: string): Item | undefined {
  return isMap(map) ? (map.items as Item[]).find((item) => isScalar(item.key) && item.key.value === key) : undefined
}

/** A pair's value as text, '' when it has none. */
const scalar = (item?: Item) => (isScalar(item?.value) && item.value.value != null ? String(item.value.value) : '')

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

const pairText = (text: string, item: Item) => {
  const { start, end } = pairLines(text, item)
  return text.slice(start, end)
}

/** A pair's lines taken out, with the blank line before it when one would be left doubled. */
function dropLines(text: string, item: Item): Edit {
  let { start, end } = pairLines(text, item)
  if (text.slice(start - 2, start) === '\n\n' && (end === text.length || text[end] === '\n')) start -= 1
  return { start, end, text: '' }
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
function setValue(text: string, item: Item, value: string): Edit {
  const node = item.value
  if (!(isScalar(node) && node.range && node.range[1] > node.range[0])) {
    const at = item.key.range[1] + 1
    return { start: at, end: at, text: ` ${value}` }
  }
  const [start, end] = node.range
  const quote = text[start]
  return { start, end, text: quote === '"' ? JSON.stringify(value) : quote === "'" ? `'${value}'` : value }
}

function apply(text: string, edits: Edit[]) {
  return [...edits]
    // Last first, so earlier offsets hold; at one spot, a replacement before an insertion.
    .sort((left, right) => right.start - left.start || right.end - left.end)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text)
}
