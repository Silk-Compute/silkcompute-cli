import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// fx reads named connections from the top level of settings.json in its
// profile folder, ~/.fx or $FX_HOME, and picks one with "provider". Ours goes
// next to the user's and becomes the default only when they have none. fx
// reads the key from SILK_API_KEY each time it sends. fx ships for macOS and
// Linux only.

const fxDir = () => {
  const moved = process.env.FX_HOME?.replace(/\/+$/, '')
  return moved && isAbsolute(moved) ? moved : join(home, '.fx')
}
const settingsFile = () => join(fxDir(), 'settings.json')

/** The settings.json we start when there is none. */
const fresh = '{\n  "$schema": "https://fx.sh/schemas/settings.json"\n}\n'

const read = (text: string | null) => {
  const value = parse(text ?? '{}')
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {}
}

function metadata(model: Model) {
  return {
    context_window: model.context,
    // fx refuses a connection whose output limit isn't below the window.
    ...(model.maxOutput < model.context ? { max_output_tokens: model.maxOutput } : {}),
    supports_tool_use: true,
    supports_vision: model.images,
    // Each level fx offers sends its own reasoning_effort; none at all when the model takes none.
    reasoning_efforts: Object.fromEntries(model.efforts.map((level) => [level, { reasoning_effort: level }])),
  }
}

/** Removes one path, then each object above it that this leaves empty. */
function drop(text: string, path: string[]) {
  text = setJsonc(text, path, undefined)
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth).reduce((value: any, key) => value?.[key], read(text))
    if (!parent || typeof parent !== 'object' || Array.isArray(parent) || Object.keys(parent).length) break
    text = setJsonc(text, path.slice(0, depth), undefined)
  }
  return text
}

export const fx: Agent = {
  id: 'fx',
  name: 'fx',
  // Another tool is also called fx, so the command alone says little: the
  // profile folder, or the binary where fx's installer puts it.
  installed: () => existsSync(fxDir()) || existsSync(join(home, '.local', 'bin', 'fx')),
  configured: () => Boolean(read(readText(settingsFile())).providers?.[provider]),
  add({ models, primary }) {
    const file = settingsFile()
    let text = readText(file) ?? fresh
    text = setJsonc(text, ['providers', provider], {
      protocol: 'openai-chat-completions',
      base_url: apiUrl,
      auth: { type: 'bearer', env: 'SILK_API_KEY' },
      model_metadata: Object.fromEntries(models.map((model) => [model.id, metadata(model)])),
    })

    // fx needs a model saved for each connection; one of ours the user picked stays.
    const settings = read(text)
    if (!models.some((model) => model.id === settings.models?.[provider])) {
      text = setJsonc(text, ['models', provider], primary.id)
    }
    // The default: ours when fx has none, which would be AI Gateway with no sign-in.
    const others = Object.keys(settings.models ?? {}).filter((name) => name !== provider)
    const signedIn = existsSync(join(fxDir(), 'api-key')) || Boolean(process.env.AI_GATEWAY_API_KEY)
    if (!settings.provider && !others.length && !signedIn) text = setJsonc(text, ['provider'], provider)
    writeText(file, text, 0o600)

    const isDefault = read(text).provider === provider
    return { file, start: isDefault ? 'fx' : `fx --provider ${provider}` }
  },
  remove() {
    const file = settingsFile()
    let text = readText(file)
    if (!text || !read(text).providers?.[provider]) return false
    text = drop(text, ['providers', provider])
    text = drop(text, ['models', provider])
    if (read(text).provider === provider) text = setJsonc(text, ['provider'], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, text.replace(/\s/g, '') === fresh.replace(/\s/g, ''))
  },
}
