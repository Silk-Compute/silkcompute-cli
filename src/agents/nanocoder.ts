import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { findNodeAtLocation, parseTree } from 'jsonc-parser'

import { home, madeFiles, onPath, readText, removeFile, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { parseJson, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Nanocoder lists its providers in agents.config.json, under nanocoder.providers
// or, in older files, a top-level providers array. Every string there can name
// an environment variable, so the key stays in SILK_API_KEY. It starts on the
// provider it ran last, else the first one listed, so ours goes at the end of
// the user's list and leads only a list it is alone in.

const name = 'Silk Compute'
const schema = 'https://raw.githubusercontent.com/Nano-Collective/nanocoder/main/schemas/agents.config.schema.json'

/** The file we start when there is none. */
const fresh = `{\n  "$schema": "${schema}"\n}\n`

/** The folder Nanocoder reads, as platform-dirs.ts resolves it. */
function configDir() {
  if (process.env.NANOCODER_CONFIG_DIR) return process.env.NANOCODER_CONFIG_DIR
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'nanocoder')
  if (process.platform === 'darwin') return join(home, 'Library', 'Preferences', 'nanocoder')
  return join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'nanocoder')
}
const configFile = () => join(configDir(), 'agents.config.json')
const preferencesFile = () => join(configDir(), 'nanocoder-preferences.json')

interface Provider {
  name?: unknown
}

const isOurs = (entry: Provider | undefined) => typeof entry?.name === 'string' && entry.name.toLowerCase() === name.toLowerCase()

/** The file's providers and where it keeps them: nanocoder.providers, else the legacy top-level array. */
function providers(config: Record<string, any>): { path: string[]; list: Provider[] } | null {
  if (Array.isArray(config.nanocoder?.providers)) return { path: ['nanocoder', 'providers'], list: config.nanocoder.providers }
  if (Array.isArray(config.providers)) return { path: ['providers'], list: config.providers }
  return null
}

function entry(models: Model[], primary: Model) {
  // The first model is the one Nanocoder starts on.
  const ordered = [primary, ...models.filter((model) => model.id !== primary.id)]
  const priced = ordered.filter((model) => model.price)
  return {
    name,
    baseUrl: `${apiUrl}/v1`,
    apiKey: '${SILK_API_KEY}',
    models: ordered.map((model) => model.id),
    contextWindows: Object.fromEntries(ordered.map((model) => [model.id, model.context])),
    ...(priced.length
      ? {
          pricing: Object.fromEntries(
            priced.map((model) => [
              model.id,
              { input: model.price!.input, output: model.price!.output, cacheRead: model.price!.cachedInput },
            ]),
          ),
        }
      : {}),
  }
}

/** setJsonc with an array index in the path, which jsonc-parser takes. */
const setAt = (text: string, path: (string | number)[], value: unknown) => setJsonc(text, path as string[], value)

/**
 * Takes one item out of an array. The last one goes from the end of the item
 * before it, which is what adding it wrote, so the layout around it stays.
 */
function removeItem(text: string, path: string[], index: number) {
  const items = findNodeAtLocation(parseTree(text)!, path)?.children ?? []
  if (index === 0 || index !== items.length - 1) return setAt(text, [...path, index], undefined)
  const previous = items[index - 1]
  const item = items[index]
  return text.slice(0, previous.offset + previous.length) + text.slice(item.offset + item.length)
}

export const nanocoder: Agent = {
  id: 'nanocoder',
  name: 'Nanocoder',
  installed: () => onPath('nanocoder') || existsSync(configFile()),
  configured: () => Boolean(providers(parseJson(readText(configFile())) ?? {})?.list.some(isOurs)),
  add({ models, primary }) {
    const file = configFile()
    let text = readText(file) ?? fresh
    const config = parseJson(text) ?? {}
    const found = providers(config)
    const value = entry(models, primary)
    if (!found) {
      // An empty file is written out whole, as Nanocoder would lay it out.
      if (!Object.keys(config).length) text = setJsonc(text, [], { nanocoder: { providers: [value] } })
      else if (config.nanocoder && typeof config.nanocoder === 'object') {
        text = setJsonc(text, ['nanocoder', 'providers'], [value])
      } else text = setJsonc(text, ['nanocoder'], { providers: [value] })
    } else {
      const index = found.list.findIndex(isOurs)
      text = setAt(text, [...found.path, index === -1 ? found.list.length : index], value)
    }
    // Nanocoder makes this file readable by its owner alone, as it can hold keys.
    writeText(file, text, 0o600)
    return { file, start: startsOnOurs(parseJson(text) ?? {}) ? 'nanocoder' : `nanocoder --provider "${name}"` }
  },
  remove() {
    const file = configFile()
    let text = readText(file)
    const config = parseJson(text) ?? {}
    const found = providers(config)
    const index = found?.list.findIndex(isOurs) ?? -1
    if (text === null || !found || index === -1) return false
    text = removeItem(text, found.path, index)
    // The list and the nanocoder section we made, when nothing else is in them.
    if (found.list.length === 1) {
      text = setJsonc(text, found.path, undefined)
      const others = Object.keys(config.nanocoder ?? {}).filter((key) => key !== 'providers')
      if (found.path.length === 2 && !others.length) text = setJsonc(text, ['nanocoder'], undefined)
    }
    // A file holding nothing but what we wrote goes, as it came.
    if (text.replace(/\s/g, '') === fresh.replace(/\s/g, '') && madeFiles.has(file)) return removeFile(file)
    // And the empty file Nanocoder seeds on its first start goes back to how it wrote it.
    return writeText(file, text.replace(/\s/g, '') === '{}' ? '{}\n' : text)
  },
}

/**
 * Whether Nanocoder starts on ours: the provider it ran last when that is
 * still listed, else the first one listed.
 */
function startsOnOurs(config: Record<string, any>) {
  const list = providers(config)?.list ?? []
  const last = parseJson(readText(preferencesFile()))?.lastProvider
  const listed = typeof last === 'string' && list.find((item) => String(item.name).toLowerCase() === last.toLowerCase())
  // A named profile can pick a provider too.
  const profile = config.nanocoder?.defaultProfile
  const picked = typeof profile === 'string' ? config.nanocoder?.profiles?.[profile]?.provider : undefined
  if (typeof picked === 'string') return picked.toLowerCase() === name.toLowerCase()
  return isOurs(listed || list[0])
}
