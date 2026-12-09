import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { findNodeAtLocation, getNodeValue, parse, parseTree, type Node } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { setJsonc } from './shared.js'
import type { Agent } from './types.js'

// CodeBuddy Code lists custom models in models.json, next to any of the
// user's own, and reads the key from SILK_API_KEY through a ${VAR} reference
// when it starts. Ours carry our name as their vendor, so a later run finds
// them. The model it starts on is settings.json's model.

const codebuddyDir = () => process.env.CODEBUDDY_CONFIG_DIR?.trim() || join(home, '.codebuddy')
const modelsFile = () => join(codebuddyDir(), 'models.json')
const settingsFile = () => join(codebuddyDir(), 'settings.json')
const vendor = 'Silk Compute'

/** The file we start from when there is none, or nothing in it. */
const freshModels = '{\n  "models": []\n}\n'
const freshSettings = (model: Model) => `{\n  "model": ${JSON.stringify(model.id)}\n}\n`

const isOurs = (model: any) => model?.vendor === vendor && typeof model?.id === 'string'
const ourIds = (text: string | null): string[] => {
  const list = parse(text ?? '{}')?.models
  return Array.isArray(list) ? list.filter(isOurs).map((model) => model.id) : []
}

function entry(model: Model) {
  return {
    id: model.id,
    name: model.label,
    vendor,
    url: `${apiUrl}/chat/completions`,
    apiKey: '${SILK_API_KEY}',
    // The prompt's limit, so the reply's room comes off the window.
    maxInputTokens: model.context > model.maxOutput ? model.context - model.maxOutput : model.context,
    maxOutputTokens: model.maxOutput,
    supportsToolCall: true,
    supportsImages: model.images,
    supportsReasoning: model.efforts.length > 0,
  }
}

/**
 * The items of an array that match, taken out with the comma and space that
 * came with them, and the array with them when nothing else is in it.
 */
function without(text: string, key: string, match: (item: unknown) => boolean) {
  const tree = parseTree(text)
  const list = tree && findNodeAtLocation(tree, [key])
  const items = (list?.type === 'array' && list.children) || []
  const marked = items.map((item) => match(getNodeValue(item)))
  if (!marked.includes(true)) return text
  if (!marked.includes(false)) return setJsonc(text, [key], undefined)
  // Each run of them: from the end of the item before it, or for a run at the start, up to the item after it.
  const end = (node: Node) => node.offset + node.length
  const cuts: { start: number; end: number }[] = []
  marked.forEach((mine, index) => {
    if (!mine || marked[index - 1]) return
    let last = index
    while (marked[last + 1]) last++
    cuts.push(
      index
        ? { start: end(items[index - 1]), end: end(items[last]) }
        : { start: items[0].offset, end: items[last + 1].offset },
    )
  })
  return cuts.reduceRight((result, cut) => result.slice(0, cut.start) + result.slice(cut.end), text)
}

/** Adds items after the array's own; setJsonc's path takes an array index as it is. */
function append(text: string, key: string, items: unknown[]) {
  const kept = (parse(text)?.[key] as unknown[]).length
  items.forEach((item, index) => {
    text = setJsonc(text, [key, kept + index] as unknown as string[], item)
  })
  return text
}

export const codebuddy: Agent = {
  id: 'codebuddy',
  name: 'CodeBuddy',
  installed: () => onPath('codebuddy') || existsSync(codebuddyDir()),
  configured: () => ourIds(readText(modelsFile())).length > 0,
  add({ models, primary }) {
    const file = modelsFile()
    const found = readText(file)
    let text = found && Object.keys(parse(found) ?? {}).length ? found : freshModels
    const list = parse(text)?.models
    if (!Array.isArray(list) || list.every(isOurs)) text = setJsonc(text, ['models'], models.map(entry))
    else text = append(without(text, 'models', isOurs), 'models', models.map(entry))
    // A list of the models CodeBuddy offers hides the rest, so ours join it.
    const shown = parse(text)?.availableModels
    if (Array.isArray(shown) && shown.length) {
      const ids = models.map((model) => model.id)
      const gone = new Set(ourIds(found).filter((id) => !ids.includes(id)))
      text = without(text, 'availableModels', (id) => gone.has(id as string))
      const left = parse(text)?.availableModels ?? []
      const missing = ids.filter((id) => !left.includes(id))
      if (!Array.isArray(parse(text)?.availableModels)) text = setJsonc(text, ['availableModels'], missing)
      else if (missing.length) text = append(text, 'availableModels', missing)
    }
    writeText(file, text)

    // Without a pick, CodeBuddy starts on a model of its own, which needs a
    // CodeBuddy sign-in: ours becomes the default then.
    const before = ourIds(found)
    let settings = readText(settingsFile())
    const current = parse(settings ?? '{}')?.model
    const gone = before.includes(current) && !models.some((model) => model.id === current)
    if (current === undefined || gone) {
      settings = settings?.trim() ? setJsonc(settings, ['model'], primary.id) : freshSettings(primary)
      writeText(settingsFile(), settings)
    }
    const isDefault = models.some((model) => model.id === parse(settings ?? '{}')?.model)
    return { file, start: isDefault ? 'codebuddy' : 'codebuddy, then pick a model with /model' }
  },
  remove() {
    const file = modelsFile()
    let text = readText(file)
    const ids = ourIds(text)
    if (!text || !ids.length) return false
    const list = parse(text).models as unknown[]
    text = list.every(isOurs) ? setJsonc(text, ['models'], []) : without(text, 'models', isOurs)
    text = without(text, 'availableModels', (id) => ids.includes(id as string))
    // A file holding nothing but what we wrote goes, as it came.
    putBack(file, text, text.replace(/\s/g, '') === freshModels.replace(/\s/g, ''))

    let settings = readText(settingsFile())
    if (settings && ids.includes(parse(settings)?.model)) {
      settings = setJsonc(settings, ['model'], undefined)
      // What is left of a file we made goes.
      putBack(settingsFile(), settings, settings === '{\n}\n')
    }
    return true
  },
}
