import { isMap, isScalar, parseDocument, type Pair } from 'yaml'

import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// MiniMax Code keeps providers of the user's own under custom_provider in
// config.yaml, and rewrites the file itself, keeping comments and the lines
// it doesn't change. So the edits only add or take out our lines. What making
// us the default replaced is kept in a comment in our entry, so removing us
// puts the file back as it was. (Helpers as in goose-config.ts, which doesn't
// export them.)

const savedNote = '# npx silkcompute remove puts back: '

/** How MiniMax Code names a model of a custom provider. */
const prefix = `custom_provider:${provider}/`
export const modelRef = (model: Model) => prefix + model.id

/** The default MiniMax Code writes on its first start, which needs a MiniMax sign-in. */
const firstRunDefault = 'minimax/MiniMax-M3.1-Flash'

interface Edit {
  start: number
  end: number
  text: string
}

type Item = Pair<any, any>

/** The original lines making us the default replaced. */
interface Saved {
  /** A defaultModel line that was empty or the first-run default. */
  defaultModel?: string
  /** A custom_provider section that was empty or on one line. */
  providers?: string
  /** The file had no line break at its end, so ours came after one we added. */
  end?: boolean
}

/**
 * Adds our provider, and makes ours the default when MiniMax Code has none of
 * its own: no default, or the first-run one while nobody is signed in to
 * MiniMax. Once ours, only a model no longer served changes.
 */
export function addToMinimax(text: string, models: Model[], primary: Model, signedIn: boolean) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const root = parseDocument(text).contents
  if (root !== null && !isMap(root)) throw new Error('config.yaml has an unexpected format, so it was skipped.')
  const providers = find(root, 'custom_provider')
  const ours = providers && find(providers.value, provider)
  const saved: Saved = ours ? (savedIn(text, ours) ?? {}) : {}
  const edits: Edit[] = []
  const lines: string[] = []

  const current = find(root, 'defaultModel')
  // Lines go at the end: a line break first when the file has none there, which remove takes off again.
  if ((!providers || !current) && text && !text.endsWith('\n')) saved.end = true

  const value = scalar(current)
  const ownKey = Boolean(scalar(find(find(root, 'minimax_api')?.value, 'apiKey')))
  let isDefault = true
  if (!current) lines.push(`defaultModel: ${modelRef(primary)}`)
  else if (value === '' || (value === firstRunDefault && !signedIn && !ownKey)) {
    saved.defaultModel = pairText(text, current).replace(/\r?\n$/, '')
    edits.push(setValue(text, current, modelRef(primary)))
  } else if (value.startsWith(prefix)) {
    if (!models.some((model) => modelRef(model) === value)) edits.push(setValue(text, current, modelRef(primary)))
  } else isDefault = false

  const entry = providerLines(models)
  if (Object.keys(saved).length) entry.splice(1, 0, `  ${savedNote}${JSON.stringify(saved)}`)
  if (!providers) lines.push('custom_provider:', ...indent(entry, '  '))
  else if (isMap(providers.value) && !providers.value.flow && providers.value.items.length) {
    edits.push(ours ? replaceLines(text, ours, entry, eol) : addLines(text, providers.value, entry, eol))
  } else {
    // An empty or one-line section: the user's providers written out, then ours.
    saved.providers = pairText(text, providers).replace(/\r?\n$/, '')
    const note = `  ${savedNote}${JSON.stringify(saved)}`
    entry.splice(1, entry[1].includes(savedNote) ? 1 : 0, note)
    const others = Object.entries(isMap(providers.value) ? providers.value.toJSON() : {})
      .filter(([key]) => key !== provider)
      .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`)
    edits.push(replaceLines(text, providers, ['custom_provider:', ...others, ...indent(entry, '  ')], eol))
  }

  let next = apply(text, edits)
  if (lines.length) next += (next && !next.endsWith('\n') ? eol : '') + lines.join(eol) + eol
  return { text: next, isDefault }
}

/** The text without our default and provider, put back as it was, or null when it has neither. */
export function removeFromMinimax(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const root = parseDocument(text).contents
  const providers = find(root, 'custom_provider')
  const ours = providers && find(providers.value, provider)
  const current = find(root, 'defaultModel')
  const defaultOurs = scalar(current).startsWith(prefix)
  if (!ours && !defaultOurs) return null

  const saved = ours ? savedIn(text, ours) : undefined
  const edits: Edit[] = []
  if (defaultOurs) {
    edits.push(
      saved?.defaultModel !== undefined
        ? { ...pairLines(text, current!), text: saved.defaultModel + eol }
        : dropLines(text, current!),
    )
  }
  if (ours) {
    const others = Object.keys(providers.value.toJSON()).filter((key) => key !== provider)
    if (saved?.providers) {
      // Put back as it was unless the user has added providers since.
      const before = parseDocument(saved.providers).toJS()?.custom_provider ?? {}
      const same = JSON.stringify(others.sort()) === JSON.stringify(Object.keys(before).sort())
      edits.push(same ? { ...pairLines(text, providers), text: saved.providers + eol } : dropLines(text, ours))
    } else edits.push(dropLines(text, others.length ? ours : providers))
  }
  const left = apply(text, edits)
  return saved?.end && left.endsWith(eol) ? left.slice(0, -eol.length) : left
}

function providerLines(models: Model[]) {
  return [
    `${provider}:`,
    '  name: Silk Compute',
    '  api: openai-completions',
    '  options:',
    '    apiKey: "${SILK_API_KEY}"',
    `    baseURL: ${JSON.stringify(`${apiUrl}/v1`)}`,
    '  models:',
    ...models.flatMap((model) => indent(modelLines(model), '    ')),
  ]
}

function modelLines(model: Model) {
  const efforts = model.efforts
  return [
    `${/^[\w.-]+$/.test(model.id) ? model.id : JSON.stringify(model.id)}:`,
    `  name: ${JSON.stringify(model.label)}`,
    '  limit:',
    `    context: ${model.context}`,
    `    output: ${model.maxOutput}`,
    ...(efforts.length
      ? [
          '  reasoning: true',
          '  thinking:',
          '    effortOptions:',
          ...efforts.map((level) => `      - ${level}`),
          `    defaultEffort: ${efforts.includes('high') ? 'high' : efforts.at(-1)}`,
        ]
      : []),
    ...(model.images ? ['  capabilities:', '    support_image: true'] : []),
  ]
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

/** Just past the line holding `at`, its line break included. */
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
  const blank = /\r?\n\r?\n$/.exec(text.slice(0, start))
  if (blank && (end === text.length || /^\r?\n/.test(text.slice(end)))) start -= blank[0].length / 2
  return { start, end, text: '' }
}

const keyIndent = (text: string, item: Item) => text.slice(lineStart(text, item.key.range[0]), item.key.range[0])
const indent = (lines: string[], prefix: string) => lines.map((line) => prefix + line)

function replaceLines(text: string, item: Item, lines: string[], eol: string): Edit {
  return { ...pairLines(text, item), text: indent(lines, keyIndent(text, item)).join(eol) + eol }
}

/** Lines added after a block map's last item, at its items' indent. */
function addLines(text: string, map: { items: Item[]; range?: [number, number, number] | null }, lines: string[], eol: string): Edit {
  const at = lineEnd(text, Math.max(map.range![1] - 1, 0))
  const prefix = keyIndent(text, map.items[0])
  const before = at > 0 && text[at - 1] !== '\n' ? eol : ''
  return { start: at, end: at, text: before + indent(lines, prefix).join(eol) + eol }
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
