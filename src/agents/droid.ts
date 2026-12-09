import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { findNodeAtLocation, getNodeValue, parse, parseTree, type Node } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Droid lists bring-your-own-key models in settings.json's customModels,
// next to any of the user's own. Ours carry ids under our prefix, the way
// Droid names a provider's models, so a later run finds and replaces them.
// Droid reads the key from SILK_API_KEY at request time.

const factoryDir = () => join(process.env.FACTORY_HOME_OVERRIDE ?? home, '.factory')
const droidFile = () => join(factoryDir(), 'settings.json')
const prefix = `custom:${provider}/`
/** The file we start from when there is none, or nothing in it. */
const fresh = '{\n  "customModels": []\n}\n'

const ourId = (id: unknown) => typeof id === 'string' && id.startsWith(prefix)
const isOurs = (model: any) => ourId(model?.id)
const hasOurs = (text: string | null) => {
  const list = parse(text ?? '{}')?.customModels
  return Array.isArray(list) && list.some(isOurs)
}

function entry(model: Model) {
  return {
    id: prefix + model.id,
    model: model.id,
    displayName: `${model.label} (Silk Compute)`,
    baseUrl: apiUrl,
    apiKey: '${SILK_API_KEY}',
    provider: 'generic-chat-completion-api',
    // Droid's limit is for the prompt, so the reply's room comes off the window.
    maxContextLimit: model.context > model.maxOutput ? model.context - model.maxOutput : model.context,
    maxOutputTokens: model.maxOutput,
    noImageSupport: !model.images,
    // Droid then offers off, low, medium and high, which the API maps onto the model's own levels.
    ...(model.efforts.length ? { reasoningEffort: 'high' } : {}),
  }
}

/**
 * Our entries taken out with the comma and space that came with them, and
 * customModels with them when nothing else is in it.
 */
function withoutOurs(text: string) {
  const tree = parseTree(text)
  const list = tree && findNodeAtLocation(tree, ['customModels'])
  const items = (list?.type === 'array' && list.children) || []
  const ours = items.map((item) => isOurs(getNodeValue(item)))
  if (!ours.includes(true)) return text
  if (!ours.includes(false)) return setJsonc(text, ['customModels'], undefined)
  // Each run of ours: from the end of the entry before it, or for a run at the start, up to the entry after it.
  const end = (node: Node) => node.offset + node.length
  const cuts: { start: number; end: number }[] = []
  ours.forEach((mine, index) => {
    if (!mine || ours[index - 1]) return
    let last = index
    while (ours[last + 1]) last++
    cuts.push(
      index
        ? { start: end(items[index - 1]), end: end(items[last]) }
        : { start: items[0].offset, end: items[last + 1].offset },
    )
  })
  return cuts.reduceRight((result, cut) => result.slice(0, cut.start) + result.slice(cut.end), text)
}

/** Removes one path, then each object above it that this leaves empty. */
function drop(text: string, path: string[]) {
  text = setJsonc(text, path, undefined)
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth).reduce((value: any, key) => value?.[key], parse(text))
    if (!parent || typeof parent !== 'object' || Array.isArray(parent) || Object.keys(parent).length) break
    text = setJsonc(text, path.slice(0, depth), undefined)
  }
  return text
}

export const droid: Agent = {
  id: 'droid',
  name: 'Droid',
  installed: () => onPath('droid') || existsSync(factoryDir()),
  configured: () => hasOurs(readText(droidFile())),
  add({ models, primary }) {
    const file = droidFile()
    const found = readText(file)
    let text = found && Object.keys(parse(found) ?? {}).length ? found : fresh
    const list = parse(text)?.customModels
    if (!Array.isArray(list) || list.every(isOurs)) text = setJsonc(text, ['customModels'], models.map(entry))
    else {
      // After the user's own; setJsonc's path takes an array index as it is.
      text = withoutOurs(text)
      const kept = parse(text).customModels.length
      models.forEach((model, index) => {
        text = setJsonc(text, ['customModels', kept + index] as unknown as string[], entry(model))
      })
    }
    // Without a pick, Droid starts on a model Factory hosts, which needs a
    // Factory sign-in and plan: ours becomes the default then.
    const current = parse(text)?.sessionDefaultSettings?.model
    const gone = ourId(current) && !models.some((model) => current === prefix + model.id)
    if (current === undefined || gone) text = setJsonc(text, ['sessionDefaultSettings', 'model'], prefix + primary.id)
    writeText(file, text)
    const isDefault = ourId(parse(text)?.sessionDefaultSettings?.model)
    return { file, start: isDefault ? 'droid' : 'droid, then pick a model with /model' }
  },
  remove() {
    const file = droidFile()
    let text = readText(file)
    if (!text || !hasOurs(text)) return false
    text = withoutOurs(text)
    if (ourId(parse(text)?.sessionDefaultSettings?.model)) text = drop(text, ['sessionDefaultSettings', 'model'])
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, !Object.keys(parse(text) ?? {}).length)
  },
}
