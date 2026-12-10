import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

/** The file we start when there is none. */
const fresh = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'

const opencodeDir = () => join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'opencode')
const opencodeFile = () =>
  ['opencode.jsonc', 'opencode.json', 'config.json'].map((name) => join(opencodeDir(), name)).find(existsSync) ??
  join(opencodeDir(), 'opencode.json')

/**
 * Whether OpenCode 2 is here, told without running it (a run makes its
 * folders): its own cli.json, the `opencode2` command its installer and npm
 * package add, or where `opencode` is installed (npm's @opencode/cli,
 * Homebrew's opencode-v2, or a version in the path).
 */
function opencode2() {
  if (existsSync(join(opencodeDir(), 'cli.json')) || onPath('opencode2')) return true
  try {
    const found = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['opencode'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const path = realpathSync(found.split(/\r?\n/)[0].trim())
    const version = /[\\/]opencode[\\/]v?(\d+)\.\d+\.\d+[\\/]/.exec(path)
    return /@opencode[\\/]cli|opencode-v2/.test(path) || Number(version?.[1] ?? 0) >= 2
  } catch {
    return false
  }
}

// OpenCode 2 has a format of its own, under `providers`, and still reads
// OpenCode 1's `provider`. Ours goes in 2's when the file already uses it or
// OpenCode 2 is here. Otherwise in 1's, which both versions read.
const v2Provider = (models: Model[]) => ({
  name: 'Silk Compute',
  env: ['SILK_API_KEY'],
  package: '@opencode/ai/providers/openai-compatible',
  settings: { baseURL: `${apiUrl}/v1` },
  compatibility: { reasoningField: 'reasoning_content' },
  models: Object.fromEntries(
    models.map((model) => [
      model.id,
      {
        name: model.label,
        capabilities: { tools: true, input: model.images ? ['text', 'image'] : ['text'], output: ['text'] },
        limit: { context: model.context, output: model.maxOutput },
        ...(model.price
          ? { cost: { input: model.price.input, output: model.price.output, cache: { read: model.price.cachedInput } } }
          : {}),
        // Listed one by one: 2's reasoning shorthand makes no "none" for this kind of provider.
        ...(model.efforts.length
          ? { variants: model.efforts.map((level) => ({ id: level, settings: { reasoningEffort: level } })) }
          : {}),
      },
    ]),
  ),
})

const v1Provider = (models: Model[]) => ({
  npm: '@ai-sdk/openai-compatible',
  name: 'Silk Compute',
  options: { baseURL: apiUrl, apiKey: '{env:SILK_API_KEY}' },
  models: Object.fromEntries(
    models.map((model) => [
      model.id,
      {
        name: model.label,
        tool_call: true,
        interleaved: { field: 'reasoning_content' },
        modalities: { input: model.images ? ['text', 'image'] : ['text'], output: ['text'] },
        limit: { context: model.context, output: model.maxOutput },
        ...(model.price
          ? { cost: { input: model.price.input, output: model.price.output, cache_read: model.price.cachedInput } }
          : {}),
        variants: Object.fromEntries(model.efforts.map((level) => [level, { reasoningEffort: level }])),
      },
    ]),
  ),
})

/** Takes our entry out of one of the two provider maps, and the map with it if that leaves it empty. */
function drop(text: string, map: 'provider' | 'providers') {
  if (!parse(text)?.[map]?.[provider]) return text
  text = setJsonc(text, [map, provider], undefined)
  const left = parse(text)?.[map]
  return left && typeof left === 'object' && !Object.keys(left).length ? setJsonc(text, [map], undefined) : text
}

const ours = (config: any) => Boolean(config?.provider?.[provider] || config?.providers?.[provider])

// OpenCode keeps every provider side by side, so ours goes next to the
// user's, and becomes the default only when they have none.
export const opencode: Agent = {
  id: 'opencode',
  name: 'OpenCode',
  installed: () => onPath('opencode') || existsSync(opencodeDir()),
  configured: () => ours(parse(readText(opencodeFile()) ?? '{}')),
  add({ models, primary }) {
    const file = opencodeFile()
    let text = readText(file) ?? fresh
    const v2 = Boolean(parse(text)?.providers) || opencode2()
    text = v2 ? drop(text, 'provider') : drop(text, 'providers')
    text = v2
      ? setJsonc(text, ['providers', provider], v2Provider(models))
      : setJsonc(text, ['provider', provider], v1Provider(models))
    const current = parse(text)?.model
    const ourModel = typeof current === 'string' && current.startsWith(`${provider}/`)
    if (!current || (ourModel && !models.some((model) => current === `${provider}/${model.id}`))) {
      text = setJsonc(text, ['model'], `${provider}/${primary.id}`)
    }
    writeText(file, text)
    const isDefault = String(parse(text)?.model).startsWith(`${provider}/`)
    return { file, start: isDefault ? 'opencode' : 'opencode, then pick a model with /models' }
  },
  remove() {
    const file = opencodeFile()
    let text = readText(file)
    if (!text || !ours(parse(text))) return false
    text = drop(drop(text, 'provider'), 'providers')
    if (String(parse(text)?.model).startsWith(`${provider}/`)) text = setJsonc(text, ['model'], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, text.replace(/\s/g, '') === fresh.replace(/\s/g, ''))
  },
}
