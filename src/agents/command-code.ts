import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Command Code keeps bring-your-own-key providers in ~/.commandcode/providers.json,
// next to the user's own, and names their models "<provider>/<model>". The key
// stays a reference: Command Code reads SILK_API_KEY when it sends. The
// startup model is "model" in settings.json or config.json, which /model writes.

const ccDir = () => join(process.env.HOME || process.env.USERPROFILE || home, '.commandcode')
const providersFile = () => join(ccDir(), 'providers.json')
const configFile = () => join(ccDir(), 'config.json')
const settingsFile = () => join(ccDir(), 'settings.json')

/** The levels Command Code accepts; it drops any other with a warning. */
const levels = ['low', 'medium', 'high', 'xhigh', 'max']

const read = (file: string) => {
  const value = parse(readText(file) ?? '{}')
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}
const ours = (model: unknown) => typeof model === 'string' && model.startsWith(`${provider}/`)
const command = () => (process.platform === 'win32' ? 'cmdc' : 'cmd')

function entry(model: Model) {
  const efforts = model.efforts.filter((level) => levels.includes(level))
  return {
    name: model.label,
    contextWindow: model.context,
    maxOutput: model.maxOutput,
    ...(efforts.length ? { reasoningEfforts: efforts } : { reasoning: false }),
    ...(model.price
      ? { cost: { input: model.price.input, output: model.price.output, cacheRead: model.price.cachedInput } }
      : {}),
  }
}

export const commandCode: Agent = {
  id: 'command-code',
  name: 'Command Code',
  installed: () => onPath('command-code') || existsSync(ccDir()),
  configured: () => Boolean(read(providersFile()).provider?.[provider]),
  add({ models, primary }) {
    const file = providersFile()
    writeText(
      file,
      setJsonc(readText(file) ?? '{}\n', ['provider', provider], {
        name: 'Silk Compute',
        baseURL: apiUrl,
        apiKey: '$SILK_API_KEY',
        models: Object.fromEntries(models.map((model) => [model.id, entry(model)])),
      }),
    )

    // The default: ours when no model is set, which would be one only a
    // Command Code plan serves; kept when it is one of ours still served.
    const current = read(settingsFile()).model ?? read(configFile()).model
    const gone = ours(current) && !models.some((model) => current === `${provider}/${model.id}`)
    if (current === undefined || (gone && read(configFile()).model === current)) {
      const text = readText(configFile())
      const model = `${provider}/${primary.id}`
      writeText(configFile(), text ? setJsonc(text, ['model'], model) : JSON.stringify({ model }, null, 2) + '\n', 0o600)
    }
    const isDefault = ours(read(settingsFile()).model ?? read(configFile()).model)
    return { file, start: isDefault ? command() : `${command()} --model ${provider}/${primary.id}` }
  },
  remove() {
    const file = providersFile()
    let text = readText(file)
    if (!text || !read(file).provider?.[provider]) return false
    text = setJsonc(text, ['provider', provider], undefined)
    if (!Object.keys(parse(text)?.provider ?? {}).length) text = setJsonc(text, ['provider'], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    putBack(file, text, !Object.keys(parse(text) ?? {}).length)

    let config = readText(configFile())
    if (config && ours(read(configFile()).model)) {
      config = setJsonc(config, ['model'], undefined)
      putBack(configFile(), config, !Object.keys(parse(config) ?? {}).length)
    }
    return true
  },
}
