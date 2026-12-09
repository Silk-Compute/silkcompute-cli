import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { home, onPath, putBack, readText, tilde, writeText } from '../files.js'
import { addToGptme, gptmeName, gptmeSettings, removeFromGptme } from './gptme-config.js'
import { provider } from './shared.js'
import type { Agent } from './types.js'

// gptme reads its config from ~/.config/gptme on every system, or from
// $XDG_CONFIG_HOME/gptme when that is an absolute path. Our provider reads the
// key from SILK_API_KEY (api_key_env) and lists the models from the API.
const gptmeDir = () => {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'gptme')
}
const configFile = () => join(gptmeDir(), 'config.toml')

/** The keys gptme picks a provider from when no model is set. */
const providerKeys = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'REQUESTY_API_KEY',
  'OPENCODE_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'MOONSHOT_API_KEY',
  'NVIDIA_API_KEY',
  'AZURE_OPENAI_API_KEY',
]

/** gptme's settings in config.toml and config.local.toml. */
const settings = (config: string) => [config, readText(join(gptmeDir(), 'config.local.toml')) ?? ''].map(gptmeSettings)

/** A model the user set, in the environment or the config files. */
const modelSet = (config: string) =>
  Boolean(process.env.MODEL || process.env.GPTME_MODEL || settings(config).some((file) => file.model))

/** A provider key or sign-in gptme would pick a model from. */
function signedIn(config: string) {
  const files = settings(config)
  if (providerKeys.some((name) => process.env[name] || files.some((file) => file.env[name]))) return true
  const signIns = ['credentials.toml', join('oauth', 'openai_subscription.json'), join('oauth', 'grok_subscription.json')]
  return signIns.some((name) => existsSync(join(gptmeDir(), name))) || existsSync(join(home, '.grok', 'auth.json'))
}

export const gptme: Agent = {
  id: 'gptme',
  name: 'gptme',
  installed: () => onPath('gptme') || existsSync(configFile()),
  configured: () => removeFromGptme(readText(configFile()) ?? '') !== null,
  add({ primary }) {
    const file = configFile()
    const before = readText(file) ?? ''
    // Ours becomes the default when gptme has nothing of the user's to start
    // on, and stays it until they set a model.
    const clean = removeFromGptme(before) ?? before
    const wasDefault = gptmeSettings(before).model.startsWith(`${provider}/`)
    const takeOver = !modelSet(clean) && (wasDefault || !signedIn(clean))
    // The format gptme sends tools in, when the user has chosen one.
    const format = process.env.TOOL_FORMAT || process.env.GPTME_TOOL_FORMAT || settings(clean).find((file) => file.env.TOOL_FORMAT)?.env.TOOL_FORMAT
    let result
    try {
      result = addToGptme(before, primary, takeOver, !format)
    } catch (error) {
      throw new Error(`${tilde(file)}: ${error instanceof Error ? error.message : error}`)
    }
    writeText(file, result.text)
    const flag = result.toolFormat || format === 'tool' ? '' : ' --tool-format tool'
    return { file, start: result.isDefault ? `gptme${flag}` : `gptme -m ${gptmeName(primary)}${flag}` }
  },
  remove() {
    const text = removeFromGptme(readText(configFile()) ?? '')
    if (text === null) return false
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(configFile(), text, text === '')
  },
}
