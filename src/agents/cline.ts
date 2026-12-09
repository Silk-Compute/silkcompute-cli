import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, makeDir, onPath, putBack, readText, writePrivate, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Cline keeps each provider's settings in providers.json, its key included,
// and the models of a provider it doesn't ship with in models.json beside it.
// Neither file can read a key from the environment, so the key goes in
// providers.json, which Cline keeps readable by its owner alone. Its VS Code
// extension reads the same two files.

const clineData = () =>
  process.env.CLINE_DATA_DIR?.trim() || join(process.env.CLINE_DIR?.trim() || join(home, '.cline'), 'data')
const settingsFile = () =>
  process.env.CLINE_PROVIDER_SETTINGS_PATH?.trim() || join(clineData(), 'settings', 'providers.json')
const modelsFile = () => join(dirname(settingsFile()), 'models.json')

/** The two files as Cline writes them with nothing in them. */
const freshSettings = '{\n  "version": 1,\n  "modes": {},\n  "providers": {}\n}\n'
const freshModels = '{\n  "version": 1,\n  "providers": {}\n}\n'

/** In our models.json entry: the default we replaced, null for none, so remove puts it back. */
const replaced = 'replacedDefault'

interface Stored {
  settings?: { model?: string; apiKey?: string; baseUrl?: string; auth?: { apiKey?: string; accessToken?: string } }
  updatedAt?: string
}
interface Settings {
  lastUsedProvider?: string
  providers?: Record<string, Stored>
}

const read = (text: string | null): Settings => parse(text ?? '{}') ?? {}

/**
 * Whether Cline starts on a provider of the user's: the one it last ran
 * with, unless that is the Cline account a fresh install starts on, never
 * signed in to.
 */
function ownDefault(state: Settings) {
  const id = state.lastUsedProvider
  if (!id || id === provider) return false
  if (id !== 'cline' && id !== 'cline-pass') return true
  return [id, 'cline'].some((name) => {
    const settings = state.providers?.[name]?.settings
    return Boolean(settings?.apiKey || settings?.auth?.apiKey || settings?.auth?.accessToken)
  })
}

const modelEntry = (model: Model) => ({
  id: model.id,
  name: model.label,
  contextWindow: model.context,
  maxTokens: model.maxOutput,
  supportsVision: model.images,
  supportsReasoning: model.efforts.length > 0,
  ...(model.price
    ? { inputPrice: model.price.input, outputPrice: model.price.output, cacheReadsPrice: model.price.cachedInput }
    : {}),
})

export const cline: Agent = {
  id: 'cline',
  name: 'Cline',
  installed: () => onPath('cline') || existsSync(clineData()),
  configured: () => Boolean(read(readText(settingsFile())).providers?.[provider]),
  add({ models, primary, key }) {
    const file = settingsFile()
    let text = readText(file) ?? freshSettings
    const state = read(text)
    const entry = state.providers?.[provider]
    // A model picked in Cline stays while we still serve it.
    const model = models.some((item) => item.id === entry?.settings?.model) ? entry!.settings!.model! : primary.id
    if (!entry) {
      const settings = { provider, apiKey: key, model, baseUrl: apiUrl }
      text = setJson(text, ['providers', provider], { settings, updatedAt: new Date().toISOString(), tokenSource: 'manual' })
    } else {
      for (const [name, value] of Object.entries({ apiKey: key, model, baseUrl: apiUrl })) {
        if ((entry.settings as Record<string, unknown> | undefined)?.[name] !== value) {
          text = setJson(text, ['providers', provider, 'settings', name], value)
        }
      }
    }

    // Ours becomes the default only when Cline has none of its own, and
    // models.json keeps what it was until remove.
    const listing = readText(modelsFile()) ?? freshModels
    const before = (parse(listing)?.providers?.[provider] ?? {}) as Record<string, unknown>
    const theirs = ownDefault(state)
    let record = theirs ? undefined : before[replaced]
    if (!theirs && state.lastUsedProvider !== provider) {
      record = state.lastUsedProvider ?? null
      text = setJson(text, ['lastUsedProvider'], provider)
    }
    makeDir(dirname(file), 0o700)
    writePrivate(file, text)

    writeText(
      modelsFile(),
      setJson(listing, ['providers', provider], {
        provider: { name: 'Silk Compute', baseUrl: apiUrl, defaultModelId: primary.id, capabilities: ['streaming', 'tools'] },
        models: Object.fromEntries(models.map((item) => [item.id, modelEntry(item)])),
        ...(record === undefined ? {} : { [replaced]: record }),
      }),
    )
    return { file, start: ownDefault(read(text)) ? `cline -P ${provider}` : 'cline' }
  },
  remove() {
    const file = settingsFile()
    let text = readText(file)
    let listing = readText(modelsFile())
    const state = read(text)
    const ours = (parse(listing ?? '{}')?.providers?.[provider] ?? null) as Record<string, unknown> | null
    if (!state.providers?.[provider] && !ours) return false

    if (text !== null) {
      if (state.providers?.[provider]) text = setJson(text, ['providers', provider], undefined)
      if (state.lastUsedProvider === provider) {
        // What it was before us, else the provider Cline ran with last.
        const others = Object.entries(state.providers ?? {})
          .filter(([id]) => id !== provider)
          .sort(([, left], [, right]) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
        const back = ours && replaced in ours ? (ours[replaced] as string | null) : (others[0]?.[0] ?? null)
        text = setJson(text, ['lastUsedProvider'], back ?? undefined)
      }
      putBack(file, text, text === freshSettings)
    }
    if (listing !== null && ours) {
      listing = setJson(listing, ['providers', provider], undefined)
      putBack(modelsFile(), listing, listing === freshModels)
    }
    return true
  },
}

/**
 * setJsonc, laid out the way Cline writes its files: an object that was
 * empty is written out whole, and one left empty reads {}.
 */
function setJson(text: string, path: string[], value: unknown) {
  const parentPath = path.slice(0, -1)
  const parent = valueAt(parse(text), parentPath)
  const empty = (node: unknown) => Boolean(node) && typeof node === 'object' && !Object.keys(node as object).length
  if (value !== undefined && parentPath.length && empty(parent)) {
    return setJsonc(text, parentPath, { [path.at(-1)!]: value })
  }
  const next = setJsonc(text, path, value)
  if (value === undefined && parentPath.length && empty(valueAt(parse(next), parentPath))) {
    return setJsonc(next, parentPath, {})
  }
  return next
}

function valueAt(value: unknown, path: string[]) {
  return path.reduce<any>((node, part) => (node && typeof node === 'object' ? node[part] : undefined), value)
}
