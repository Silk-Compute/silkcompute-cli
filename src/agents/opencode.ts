import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl } from '../models.js'
import { provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

/** The file we start when there is none. */
const fresh = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'

const opencodeDir = () => join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'opencode')
const opencodeFile = () =>
  ['opencode.jsonc', 'opencode.json', 'config.json'].map((name) => join(opencodeDir(), name)).find(existsSync) ??
  join(opencodeDir(), 'opencode.json')
// OpenCode keeps every provider side by side, so ours goes next to the
// user's, and becomes the default only when they have none.
export const opencode: Agent = {
  id: 'opencode',
  name: 'OpenCode',
  installed: () => onPath('opencode') || existsSync(opencodeDir()),
  configured: () => Boolean(parse(readText(opencodeFile()) ?? '{}')?.provider?.[provider]),
  add({ models, primary }) {
    const file = opencodeFile()
    let text = readText(file) ?? fresh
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
    const current = parse(text)?.model
    const ours = typeof current === 'string' && current.startsWith(`${provider}/`)
    if (!current || (ours && !models.some((model) => current === `${provider}/${model.id}`))) {
      text = setJsonc(text, ['model'], `${provider}/${primary.id}`)
    }
    writeText(file, text)
    const isDefault = String(parse(text)?.model).startsWith(`${provider}/`)
    return { file, start: isDefault ? 'opencode' : 'opencode, then pick a model with /models' }
  },
  remove() {
    const file = opencodeFile()
    let text = readText(file)
    if (!text || !parse(text)?.provider?.[provider]) return false
    text = setJsonc(text, ['provider', provider], undefined)
    if (String(parse(text)?.model).startsWith(`${provider}/`)) text = setJsonc(text, ['model'], undefined)
    const left = parse(text) ?? {}
    if (left.provider && !Object.keys(left.provider).length) text = setJsonc(text, ['provider'], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, text.replace(/\s/g, '') === fresh.replace(/\s/g, ''))
  },
}
