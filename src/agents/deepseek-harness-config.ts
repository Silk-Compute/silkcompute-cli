import { isMap, isScalar, isSeq, parseDocument, type Pair, type YAMLMap, type YAMLSeq } from 'yaml'

import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// DeepSeek Harness builds each profile from layers of patches. A profile's own
// cordis.patch.yml is the layer its Settings → Models page writes, so ours goes
// there, next to the user's providers in the llm-pi-ai entry: a layer above it
// would replace their providers and lock that page. dsh rewrites the file
// itself, keeping comments and the lines it doesn't change, so the edits only
// add or take out our lines. Text in and out is LF. (Helpers as in
// minimax-code-config.ts, which doesn't export them.)

const entryId = 'llm-pi-ai'

/** dsh's reasoning levels; "off" sends our "none". */
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const unexpected = 'cordis.patch.yml has a layout this tool does not edit. Add Silk Compute in Settings → Models instead.'

interface Edit {
  start: number
  end: number
  text: string
}

type Item = Pair<any, any>

/** The patch file with our provider in it. */
export function addToDsh(text: string, models: Model[]) {
  const root = parseDocument(text).contents
  const ours = providerLines(models)
  const block = (prefix: string) =>
    indent([`- id: ${entryId}`, '  config:', '    providers:', ...indent(ours, '      ')], prefix).join('\n') + '\n'

  // A fresh profile's file is a comment and `[]`: our entry takes the `[]`'s place.
  if (root === null) return text + (text && !text.endsWith('\n') ? '\n' : '') + block('')
  if (isSeq(root) && root.flow && !root.items.length) {
    const { start, end } = { start: lineStart(text, root.range![0]), end: lineEnd(text, root.range![1] - 1) }
    return text.slice(0, start) + block(text.slice(start, root.range![0])) + text.slice(end)
  }
  if (!isSeq(root) || root.flow) throw new Error(unexpected)

  const entry = findEntry(root)
  if (!entry) {
    const last = root.items.at(-1) as YAMLMap
    const at = lineEnd(text, last.range![1] - 1)
    const before = text[at - 1] === '\n' ? '' : '\n'
    return text.slice(0, at) + before + block(' '.repeat(column(text, root.range![0]))) + text.slice(at)
  }
  const config = find(entry, 'config')
  if (!config) return apply(text, [addLines(text, entry, ['config:', '  providers:', ...indent(ours, '    ')])])
  if (!isMap(config.value) || config.value.flow || !config.value.items.length) throw new Error(unexpected)
  const providers = find(config.value, 'providers')
  if (!providers) return apply(text, [addLines(text, config.value, ['providers:', ...indent(ours, '  ')])])
  const current = find(providers.value, provider)
  if (current) return apply(text, [replaceLines(text, current, ours)])
  if (isMap(providers.value) && !providers.value.flow && providers.value.items.length) {
    return apply(text, [addLines(text, providers.value, ours)])
  }
  // `providers: {}` or nothing: written out as a block holding ours.
  if (isMap(providers.value) ? providers.value.items.length : providers.value != null && !isScalar(providers.value)) {
    throw new Error(unexpected)
  }
  return apply(text, [replaceLines(text, providers, ['providers:', ...indent(ours, '  ')])])
}

/** The patch file without our provider, or null when it has none. */
export function removeFromDsh(text: string) {
  const root = parseDocument(text).contents
  if (!isSeq(root)) return null
  const entry = findEntry(root)
  const config = entry && find(entry, 'config')
  const providers = config && find(config.value, 'providers')
  const ours = providers && find(providers.value, provider)
  if (!entry || !config || !providers || !ours) return null

  const keys = (map: YAMLMap) => (map.items as Item[]).map((item) => item.key?.value)
  if (keys(providers.value).length > 1) return apply(text, [dropLines(text, ours)])
  if (keys(config.value).length > 1) return apply(text, [dropLines(text, providers)])
  if (keys(entry).some((key) => key !== 'id' && key !== 'config')) return apply(text, [dropLines(text, config)])
  // The entry was ours alone; a list left empty is `[]` again, as dsh writes it.
  const start = lineStart(text, entry.range![0])
  const end = lineEnd(text, entry.range![1] - 1)
  const empty = root.items.length === 1 ? text.slice(start, start + column(text, entry.range![0]) - 2) + '[]' + (end < text.length || text.endsWith('\n') ? '\n' : '') : ''
  return text.slice(0, start) + empty + text.slice(end)
}

function providerLines(models: Model[]) {
  return [
    `${provider}:`,
    '  displayName: Silk Compute',
    '  api: openai-completions',
    `  baseURL: ${JSON.stringify(`${apiUrl}/v1`)}`,
    '  apiKeyEnv: SILK_API_KEY',
    '  models:',
    ...models.flatMap((model) => indent(modelLines(model), '    ')),
  ]
}

function modelLines(model: Model) {
  // Each level sends its own reasoning_effort; levels we don't serve are left out.
  const efforts = levels
    .map((level) => [level, level === 'off' ? 'none' : level])
    .filter(([, effort]) => model.efforts.includes(effort))
  return [
    `- id: ${JSON.stringify(model.id)}`,
    `  name: ${JSON.stringify(model.label)}`,
    `  contextWindow: ${model.context}`,
    `  maxTokens: ${model.maxOutput}`,
    ...(model.images ? ['  input: [text, image]'] : []),
    ...(efforts.some(([level]) => level !== 'off')
      ? ['  reasoningEfforts:', ...efforts.map(([level, effort]) => `    ${level === 'off' ? "'off'" : level}: ${effort}`)]
      : []),
  ]
}

/** The list's llm-pi-ai entry: a patch of that id, not an insert. */
function findEntry(seq: YAMLSeq) {
  return (seq.items as unknown[]).find(
    (item): item is YAMLMap => isMap(item) && find(item, 'id')?.value?.value === entryId && !find(item, 'insert'),
  )
}

function find(map: unknown, key: string): Item | undefined {
  return isMap(map) ? (map.items as Item[]).find((item) => isScalar(item.key) && item.key.value === key) : undefined
}

const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1
const column = (text: string, at: number) => at - lineStart(text, at)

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

function dropLines(text: string, item: Item): Edit {
  return { ...pairLines(text, item), text: '' }
}

/** A key's indent as spaces, also for the first key of a list item, which follows its "- ". */
const keyIndent = (text: string, item: Item) => ' '.repeat(column(text, item.key.range[0]))
const indent = (lines: string[], prefix: string) => lines.map((line) => prefix + line)

function replaceLines(text: string, item: Item, lines: string[]): Edit {
  return { ...pairLines(text, item), text: indent(lines, keyIndent(text, item)).join('\n') + '\n' }
}

/** Lines added after a block map's last item, at its items' indent. */
function addLines(text: string, map: YAMLMap, lines: string[]): Edit {
  const at = lineEnd(text, Math.max(map.range![1] - 1, 0))
  const prefix = keyIndent(text, map.items[0] as Item)
  const before = at > 0 && text[at - 1] !== '\n' ? '\n' : ''
  return { start: at, end: at, text: before + indent(lines, prefix).join('\n') + '\n' }
}

function apply(text: string, edits: Edit[]) {
  return [...edits]
    .sort((left, right) => right.start - left.start || right.end - left.end)
    .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text)
}
