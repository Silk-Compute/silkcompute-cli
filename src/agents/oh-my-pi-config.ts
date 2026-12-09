import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from 'yaml'

import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// Oh My Pi keeps custom providers under `providers` in models.yml and rewrites
// the file itself, keeping comments and the lines it doesn't change, so the
// edits only add or take out our lines. Text in and out is LF. (Helpers as in
// minimax-code-config.ts, which doesn't export them.)

/** Oh My Pi's thinking levels; ours without "none". */
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const unexpected = 'models.yml has a layout this tool does not edit. Add Silk Compute under providers there instead.'

interface Edit {
  start: number
  end: number
  text: string
}

type Item = Pair<any, any>

/** models.yml with our provider in it. */
export function addToOmp(text: string, models: Model[]) {
  const root = parseDocument(text).contents
  if (root !== null && (!isMap(root) || root.flow)) throw new Error(unexpected)
  const ours = providerLines(models)
  const providers = find(root, 'providers')
  if (!providers) return text + (text && !text.endsWith('\n') ? '\n' : '') + ['providers:', ...indent(ours, '  ')].join('\n') + '\n'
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

/** models.yml without our provider, or null when it has none. */
export function removeFromOmp(text: string) {
  const root = parseDocument(text).contents
  const providers = find(root, 'providers')
  const ours = providers && find(providers.value, provider)
  if (!ours) return null
  return apply(text, [dropLines(text, (providers.value as YAMLMap).items.length > 1 ? ours : providers)])
}

function providerLines(models: Model[]) {
  return [
    `${provider}:`,
    `  baseUrl: ${JSON.stringify(`${apiUrl}/v1`)}`,
    '  api: openai-completions',
    // The name of a variable reads as its value.
    '  apiKey: SILK_API_KEY',
    '  models:',
    ...models.flatMap((model) => indent(modelLines(model), '    ')),
  ]
}

function modelLines(model: Model) {
  const efforts = levels.filter((level) => model.efforts.includes(level))
  return [
    `- id: ${JSON.stringify(model.id)}`,
    `  name: ${JSON.stringify(model.label)}`,
    ...(efforts.length ? ['  reasoning: true', '  thinking:', '    mode: effort', `    efforts: [${efforts.join(', ')}]`] : []),
    `  input: [${model.images ? 'text, image' : 'text'}]`,
    `  contextWindow: ${model.context}`,
    `  maxTokens: ${model.maxOutput}`,
    ...(model.price
      ? [
          '  cost:',
          `    input: ${model.price.input}`,
          `    output: ${model.price.output}`,
          `    cacheRead: ${model.price.cachedInput}`,
          `    cacheWrite: ${model.price.input}`,
        ]
      : []),
  ]
}

function find(map: unknown, key: string): Item | undefined {
  return isMap(map) ? (map.items as Item[]).find((item) => isScalar(item.key) && item.key.value === key) : undefined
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

function dropLines(text: string, item: Item): Edit {
  return { ...pairLines(text, item), text: '' }
}

const keyIndent = (text: string, item: Item) => ' '.repeat(item.key.range[0] - lineStart(text, item.key.range[0]))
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
