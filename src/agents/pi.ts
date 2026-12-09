import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Pi keeps endpoints in models.json and the startup model in settings.json,
// both in its agent folder. Ours goes next to the user's providers, and
// becomes the default only when they have none.

const piDir = () => process.env.PI_CODING_AGENT_DIR ?? join(home, '.pi', 'agent')
const modelsFile = () => join(piDir(), 'models.json')
const settingsFile = () => join(piDir(), 'settings.json')

/** The models.json we start when there is none. */
const fresh = '{\n  "$schema": "https://pi.dev/schemas/models.schema.json"\n}\n'

/** Pi's thinking levels; "off" sends our "none". */
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const read = (file: string) => {
  const value = parse(readText(file) ?? '{}')
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function entry(model: Model) {
  const thinks = model.efforts.length > 0
  return {
    id: model.id,
    name: model.label,
    reasoning: thinks,
    // Each level sends its own reasoning_effort; levels we don't serve are hidden.
    ...(thinks
      ? {
          thinkingLevelMap: Object.fromEntries(
            levels.map((level) => {
              const effort = level === 'off' ? 'none' : level
              return [level, model.efforts.includes(effort) ? effort : null]
            }),
          ),
        }
      : {}),
    input: model.images ? ['text', 'image'] : ['text'],
    contextWindow: model.context,
    maxTokens: model.maxOutput,
    ...(model.price
      ? {
          cost: {
            input: model.price.input,
            output: model.price.output,
            cacheRead: model.price.cachedInput,
            cacheWrite: model.price.input,
          },
        }
      : {}),
  }
}

export const pi: Agent = {
  id: 'pi',
  name: 'Pi',
  installed: () => onPath('pi') || existsSync(piDir()),
  configured: () => Boolean(read(modelsFile()).providers?.[provider]),
  add({ models, primary }) {
    const file = modelsFile()
    writeText(
      file,
      setJsonc(readText(file) ?? fresh, ['providers', provider], {
        name: 'Silk Compute',
        baseUrl: apiUrl,
        api: 'openai-completions',
        apiKey: '$SILK_API_KEY',
        models: models.map(entry),
      }),
    )

    // The default: ours when Pi has none, kept when it is one of ours.
    const settings = read(settingsFile())
    const ours = settings.defaultProvider === provider
    let text = readText(settingsFile())
    if (!settings.defaultProvider && !settings.defaultModel) {
      const fields = { defaultProvider: provider, defaultModel: primary.id }
      if (text === null) text = JSON.stringify(fields, null, 2) + '\n'
      else for (const [name, value] of Object.entries(fields)) text = setJsonc(text, [name], value)
    } else if (ours && !models.some((model) => model.id === settings.defaultModel)) {
      text = setJsonc(text!, ['defaultModel'], primary.id)
    }
    if (text !== null) writeText(settingsFile(), text)
    const isDefault = read(settingsFile()).defaultProvider === provider
    return { file, start: isDefault ? 'pi' : `pi --model ${provider}/${primary.id}` }
  },
  remove() {
    const file = modelsFile()
    let text = readText(file)
    if (!text || !parse(text)?.providers?.[provider]) return false
    text = setJsonc(text, ['providers', provider], undefined)
    const left = parse(text) ?? {}
    if (left.providers && !Object.keys(left.providers).length) text = setJsonc(text, ['providers'], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    putBack(file, text, text.replace(/\s/g, '') === fresh.replace(/\s/g, ''))

    let settings = readText(settingsFile())
    if (settings && read(settingsFile()).defaultProvider === provider) {
      settings = setJsonc(settings, ['defaultProvider'], undefined)
      settings = setJsonc(settings, ['defaultModel'], undefined)
      putBack(settingsFile(), settings, settings.replace(/\s/g, '') === '{}')
    }
    return true
  },
}
