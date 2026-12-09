import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Qwen Code keeps models per provider id in settings.json. Ours sits under
// its own id, mapped to the OpenAI protocol, so the user's providers stay as
// they were. It reads the key from SILK_API_KEY through the entries' envKey.

/** The file we start from when there is none or it is empty, at the version Qwen Code would add to it. */
const fresh = '{\n  "$version": 4\n}\n'

const qwenDir = () => process.env.QWEN_HOME ?? join(home, '.qwen')
const qwenFile = () => join(qwenDir(), 'settings.json')

/** The effort tiers Qwen Code knows; "none" is its thinking switch. */
const tiers = ['low', 'medium', 'high', 'xhigh', 'max']

function entry(model: Model) {
  const efforts = tiers.filter((level) => model.efforts.includes(level))
  return {
    id: model.id,
    name: model.label,
    description: 'Silk Compute',
    envKey: 'SILK_API_KEY',
    baseUrl: apiUrl,
    ...(efforts.length
      ? {
          capabilities: {
            reasoning: {
              profile: 'openai-effort',
              efforts,
              defaultEffort: efforts.includes('high') ? 'high' : efforts.at(-1),
              ...(model.efforts.includes('none') ? {} : { canDisable: false }),
            },
          },
        }
      : {}),
    generationConfig: {
      contextWindowSize: model.context,
      modalities: model.images ? { image: true } : {},
      samplingParams: { max_tokens: model.maxOutput },
    },
  }
}

const ourIds = (settings: any): unknown[] =>
  Array.isArray(settings?.modelProviders?.[provider]) ? settings.modelProviders[provider].map((model: any) => model?.id) : []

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

export const qwenCode: Agent = {
  id: 'qwen-code',
  name: 'Qwen Code',
  installed: () => onPath('qwen') || existsSync(qwenDir()),
  configured: () => ourIds(parse(readText(qwenFile()) ?? '{}')).length > 0,
  add({ models, primary }) {
    const file = qwenFile()
    const found = readText(file)
    let text = found && Object.keys(parse(found) ?? {}).length ? found : fresh
    const before = ourIds(parse(text))
    text = setJsonc(text, ['modelProviders', provider], models.map(entry))
    text = setJsonc(text, ['providerProtocol', provider], 'openai')
    const settings = parse(text)
    const selected = settings?.security?.auth?.selectedType
    const name = settings?.model?.name
    // Qwen Code has no default until an auth type is chosen: then ours is it.
    if (selected === undefined && name === undefined) {
      text = setJsonc(text, ['security', 'auth', 'selectedType'], 'openai')
      text = setJsonc(text, ['model', 'name'], primary.id)
    } else if (selected === 'openai' && before.includes(name) && !models.some((model) => model.id === name)) {
      // Our model it started on is no longer served.
      text = setJsonc(text, ['model', 'name'], primary.id)
    }
    writeText(file, text)
    const now = parse(text)
    const isDefault =
      now?.security?.auth?.selectedType === 'openai' && models.some((model) => model.id === now?.model?.name)
    return { file, start: isDefault ? 'qwen' : 'qwen, then pick a model with /model' }
  },
  remove() {
    const file = qwenFile()
    let text = readText(file)
    if (!text) return false
    const ids = ourIds(parse(text))
    if (!ids.length) return false
    text = drop(text, ['modelProviders', provider])
    text = drop(text, ['providerProtocol', provider])
    // Started on one of ours: back to no choice, as before.
    const settings = parse(text)
    if (ids.includes(settings?.model?.name)) {
      text = drop(text, ['model', 'name'])
      if (settings.model.baseUrl === apiUrl) text = drop(text, ['model', 'baseUrl'])
      if (settings.security?.auth?.selectedType === 'openai') text = drop(text, ['security', 'auth', 'selectedType'])
    }
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, Object.keys(parse(text) ?? {}).every((key) => key === '$version'))
  },
}
