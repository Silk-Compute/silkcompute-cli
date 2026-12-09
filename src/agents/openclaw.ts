import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse, type ParseError } from 'jsonc-parser'

import { home, onPath, putBack, readText, tilde, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setEnvLine, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// OpenClaw reads one JSON5 file, which its own writes keep as plain JSON.
// Ours goes next to the user's providers under models.providers, and becomes
// the primary model only when they have none. Its Gateway runs as a service
// that doesn't see the shell's variables, so the key also goes in its .env.

const stateDir = () => process.env.OPENCLAW_STATE_DIR ?? join(process.env.OPENCLAW_HOME ?? home, '.openclaw')
const configFile = () => process.env.OPENCLAW_CONFIG_PATH ?? join(stateDir(), 'openclaw.json')
const envFile = () => join(stateDir(), '.env')

/** The config, or throws when it is JSON5 we can't edit without rewriting it. */
function load(file: string) {
  const text = readText(file)
  if (text === null || !text.trim()) return { text: '{}\n', config: {} as Record<string, any> }
  const errors: ParseError[] = []
  const config = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`Could not safely update ${tilde(file)} because some property names are not in quotes. Add quotes around the key names and run this again.`)
  }
  return { text, config: config as Record<string, any> }
}

function loaded(file: string) {
  try {
    return load(file)
  } catch {
    return null
  }
}

function entry(model: Model) {
  const efforts = model.efforts.filter((effort) => effort !== 'none')
  return {
    id: model.id,
    name: model.label,
    reasoning: efforts.length > 0,
    input: model.images ? ['text', 'image'] : ['text'],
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
    contextWindow: model.context,
    maxTokens: model.maxOutput,
    compat: {
      supportsUsageInStreaming: true,
      // The reasoning_effort values we take, and "none" for /think off.
      ...(efforts.length
        ? {
            supportedReasoningEfforts: model.efforts,
            ...(model.efforts.includes('none') ? { reasoningEffortMap: { off: 'none' } } : {}),
          }
        : {}),
    },
  }
}

const primaryOf = (config: Record<string, any>) => {
  const model = config.agents?.defaults?.model
  return typeof model === 'string' ? model : model?.primary
}

export const openclaw: Agent = {
  id: 'openclaw',
  name: 'OpenClaw',
  installed: () => onPath('openclaw') || existsSync(stateDir()),
  configured: () => Boolean(loaded(configFile())?.config.models?.providers?.[provider]),
  add({ models, primary, key }) {
    const file = configFile()
    let { text, config } = load(file)
    text = setJsonc(text, ['models', 'providers', provider], {
      name: 'Silk Compute',
      baseUrl: apiUrl,
      api: 'openai-completions',
      apiKey: '${SILK_API_KEY}',
      models: models.map(entry),
    })
    // The primary: ours when OpenClaw has none, kept when it is one of ours.
    const current = primaryOf(config)
    const ours = typeof current === 'string' && current.startsWith(`${provider}/`)
    if (!current || (ours && !models.some((model) => current === `${provider}/${model.id}`))) {
      const path = ['agents', 'defaults', 'model', ...(typeof config.agents?.defaults?.model === 'string' ? [] : ['primary'])]
      text = setJsonc(text, path, `${provider}/${primary.id}`)
    }
    // A new file laid out the way OpenClaw writes its own.
    if (!Object.keys(config).length && !readText(file)?.trim()) text = JSON.stringify(parse(text), null, 2) + '\n'
    writeText(file, text, 0o600)
    setEnvLine(envFile(), 'SILK_API_KEY', key)
    const isDefault = String(primaryOf(parse(text))).startsWith(`${provider}/`)
    // A running Gateway takes the new provider at once, but reads .env only when it starts.
    return { file, start: `openclaw gateway restart, then ${isDefault ? 'openclaw' : 'run /model in openclaw'}` }
  },
  remove() {
    const file = configFile()
    // Only a file we can edit holds what we wrote.
    const found = loaded(file)
    if (!found?.config.models?.providers?.[provider]) return false
    let { text, config } = found
    text = setJsonc(text, ['models', 'providers', provider], undefined)
    const emptied = [['models', 'providers'], ['models']]
    if (String(primaryOf(config)).startsWith(`${provider}/`)) {
      const model = config.agents.defaults.model
      text = setJsonc(text, ['agents', 'defaults', 'model', ...(typeof model === 'string' ? [] : ['primary'])], undefined)
      emptied.push(['agents', 'defaults', 'model'], ['agents', 'defaults'], ['agents'])
    }
    // Then the objects that held only ours, innermost first.
    for (const path of emptied) {
      const value = path.reduce<any>((node, part) => node?.[part], parse(text))
      if (value && typeof value === 'object' && !Object.keys(value).length) text = setJsonc(text, path, undefined)
    }
    // A file holding nothing but what we wrote goes, as it came.
    putBack(file, text, text.replace(/\s/g, '') === '{}')
    setEnvLine(envFile(), 'SILK_API_KEY', null)
    return true
  },
}
