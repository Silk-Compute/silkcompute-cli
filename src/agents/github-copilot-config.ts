import { applyEdits, modify, parse, type FormattingOptions, type JSONPath, type ParseError } from 'jsonc-parser'

import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'

// Two files, both JSON that the tools also rewrite themselves: the Copilot
// CLI's providers.json (an object with `providers` and `models` arrays) and
// VS Code's chatLanguageModels.json (an array of provider groups). Ours is
// added to the end of each array and edited in place, so the user's entries
// keep their text, and taking ours out leaves the file as it was.

/** The providers.json we start from when there is none; left like this after a remove, the file goes. */
export const freshProviders = '{\n  "providers": [],\n  "models": []\n}\n'
/**
 * The chatLanguageModels.json we start from. VS Code writes `[]` with no line
 * break, so the break tells a file we made from one it made.
 */
export const freshGroups = '[]\n'

/** Our group in VS Code's Language Models editor. */
const groupName = 'Silk Compute'
const vendor = 'customendpoint'

/** The reasoning levels the Copilot CLI accepts in a model entry. */
const cliEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function addToProviders(text: string | null, models: Model[], keyCommand: string) {
  let next = text?.trim() ? text : freshProviders
  const current = parseObject(next, 'providers.json')
  const options = formatting(next, '  ')
  const entry = { name: provider, type: 'openai', baseUrl: apiUrl, apiKeyCommand: keyCommand }
  const providers = Array.isArray(current.providers) ? current.providers : null
  const at = providers?.findIndex((item) => item?.name === provider) ?? -1
  if (!providers) next = edit(next, ['providers'], [entry], options)
  else if (at === -1) next = edit(next, ['providers', -1], entry, options, true)
  else if (!same(providers[at], entry)) next = edit(next, ['providers', at], entry, options)

  const entries = models.map(cliModel)
  const list = Array.isArray(current.models) ? current.models : null
  const ours = (list ?? []).flatMap((item, index) => (item?.provider === provider ? [index] : []))
  if (!list) next = edit(next, ['models'], entries, options)
  else if (!same(ours.map((index) => list[index]), entries)) {
    for (const index of ours.reverse()) next = edit(next, ['models', index], undefined, options)
    for (const item of entries) next = edit(next, ['models', -1], item, options, true)
  }
  return next
}

/** The text without our provider and models, or null when it has neither. */
export function removeFromProviders(text: string) {
  const current = parseObject(text, 'providers.json')
  const options = formatting(text, '  ')
  const indexes = (list: unknown, key: 'name' | 'provider') =>
    (Array.isArray(list) ? list : []).flatMap((item, index) => (item?.[key] === provider ? [index] : [])).reverse()
  const models = indexes(current.models, 'provider')
  const providers = indexes(current.providers, 'name')
  if (!models.length && !providers.length) return null
  let next = text
  for (const index of models) next = edit(next, ['models', index], undefined, options)
  for (const index of providers) next = edit(next, ['providers', index], undefined, options)
  return next
}

export function addToVsCode(text: string | null, models: Model[]) {
  let next = text?.trim() ? text : freshGroups
  const groups = parseArray(next)
  const options = formatting(next, '\t')
  const group = {
    name: groupName,
    vendor,
    apiType: 'chat-completions',
    models: models.map(vsCodeModel),
  }
  const at = groups.findIndex(isOurs)
  if (at === -1) return edit(next, [-1], group, options, true)
  // The rest of the group, such as the key VS Code keeps for it, stays.
  for (const key of ['apiType', 'models'] as const) {
    if (!same(groups[at][key], group[key])) next = edit(next, [at, key], group[key], options)
  }
  return next
}

/** The text without our group, or null when it has none. */
export function removeFromVsCode(text: string) {
  const groups = parseArray(text)
  const ours = groups.flatMap((group, index) => (isOurs(group) ? [index] : [])).reverse()
  if (!ours.length) return null
  const options = formatting(text, '\t')
  return ours.reduce((next, index) => edit(next, [index], undefined, options), text)
}

function cliModel(model: Model) {
  const efforts = model.efforts.filter((level) => cliEfforts.includes(level))
  return {
    id: model.id,
    provider,
    name: model.label,
    maxPromptTokens: promptTokens(model),
    maxContextWindowTokens: model.context,
    maxOutputTokens: model.maxOutput,
    capabilities: {
      supports: {
        toolCalls: true,
        streaming: true,
        vision: model.images,
        ...(efforts.length ? { reasoning_effort: efforts } : {}),
      },
    },
  }
}

function vsCodeModel(model: Model) {
  return {
    id: model.id,
    name: model.label,
    url: `${apiUrl}/chat/completions`,
    toolCalling: true,
    vision: model.images,
    // Sends a reply's reasoning back with it, which reasoning models need between tool calls.
    thinking: true,
    maxInputTokens: promptTokens(model),
    maxOutputTokens: model.maxOutput,
    ...(model.efforts.length ? { supportsReasoningEffort: model.efforts } : {}),
  }
}

/** The context less the room kept for the reply. */
const promptTokens = (model: Model) => Math.max(model.context - model.maxOutput, Math.floor(model.context / 2))

const isOurs = (group: any) => group?.vendor === vendor && group?.name === groupName

function edit(text: string, path: JSONPath, value: unknown, formattingOptions: FormattingOptions, insert = false) {
  return applyEdits(text, modify(text, path, value, { formattingOptions, isArrayInsertion: insert }))
}

/** The file's own indent, or the tool's when the file has none yet. */
function formatting(text: string, fallback: string): FormattingOptions {
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? fallback
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return unit.startsWith('\t') ? { insertSpaces: false, tabSize: 4, eol } : { insertSpaces: true, tabSize: unit.length, eol }
}

function parseObject(text: string, name: string): Record<string, any> {
  const value = parseStrict(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} has an unexpected format, so it was skipped.`)
  return value
}

function parseArray(text: string): any[] {
  const value = parseStrict(text)
  if (!Array.isArray(value)) throw new Error('chatLanguageModels.json has an unexpected format, so it was skipped.')
  return value
}

/** The parsed file, or undefined when it has a syntax error we'd only make worse. */
function parseStrict(text: string) {
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true })
  return errors.length ? undefined : value
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
