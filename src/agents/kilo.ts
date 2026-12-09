import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, madeFiles, onPath, readText, removeFile, writeText } from '../files.js'
import { apiUrl } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Kilo's CLI is built on OpenCode and reads the same config format from its
// own folder. Its VS Code extension runs that CLI, so both get our models.

/** What Kilo writes on its first start, with a newline at the end so remove can tell ours from Kilo's. */
const fresh = '{\n  "$schema": "https://app.kilo.ai/config.json"\n}\n'

const kiloDir = () => join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'kilo')
/** Kilo merges these in this order, the later ones winning. */
const loadOrder = ['config.json', 'kilo.json', 'kilo.jsonc', 'opencode.json', 'opencode.jsonc']
/**
 * Kilo's mark that it has decided a user's shell permission. On its first
 * start it lets an existing config run shell commands without asking, so a
 * config we create for a new user carries Kilo's new-user decision with it.
 */
const permissionMark = () => join(kiloDir(), '.bash-permission-migrated')
/** The file Kilo writes its own settings to. */
const kiloFile = () =>
  ['kilo.jsonc', 'kilo.json', 'opencode.jsonc', 'opencode.json', 'config.json']
    .map((name) => join(kiloDir(), name))
    .find(existsSync) ?? join(kiloDir(), 'kilo.jsonc')

/** The model Kilo starts on, with our file's text in place of what is on disk. */
function startModel(file: string, text: string) {
  let model: unknown
  for (const path of loadOrder.map((name) => join(kiloDir(), name))) {
    const value = parse((path === file ? text : readText(path)) ?? '{}')?.model
    if (typeof value === 'string' && value) model = value
  }
  return typeof model === 'string' ? model : undefined
}

export const kilo: Agent = {
  id: 'kilo',
  name: 'Kilo Code',
  installed: () => onPath('kilo') || existsSync(kiloDir()),
  configured: () => Boolean(parse(readText(kiloFile()) ?? '{}')?.provider?.[provider]),
  add({ models, primary }) {
    const file = kiloFile()
    const before = readText(file)
    let text = before ?? fresh
    text = setJsonc(text, ['provider', provider], {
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
    // Ours becomes the default only when Kilo has none, or one of ours it no longer has.
    const current = startModel(file, text)
    const ours = current?.startsWith(`${provider}/`)
    if (!current || (ours && !models.some((model) => current === `${provider}/${model.id}`))) {
      text = setJsonc(text, ['model'], `${provider}/${primary.id}`)
    }
    if (before === null && !existsSync(permissionMark())) writeText(permissionMark(), '')
    writeText(file, text)
    const isDefault = Boolean(startModel(file, text)?.startsWith(`${provider}/`))
    return { file, start: isDefault ? 'kilo' : 'kilo, then pick a model with /models' }
  },
  remove() {
    const file = kiloFile()
    let text = readText(file)
    if (!text || !parse(text)?.provider?.[provider]) return false
    text = setJsonc(text, ['provider', provider], undefined)
    if (String(parse(text)?.model).startsWith(`${provider}/`)) text = setJsonc(text, ['model'], undefined)
    const left = parse(text) ?? {}
    if (left.provider && !Object.keys(left.provider).length) text = setJsonc(text, ['provider'], undefined)
    // A file holding nothing but what we wrote goes, as it came. Without a
    // config Kilo takes the user as new again, so its mark can go too.
    if (text === fresh && madeFiles.has(file)) {
      if (madeFiles.has(permissionMark())) removeFile(permissionMark())
      return removeFile(file)
    }
    return writeText(file, text)
  },
}
