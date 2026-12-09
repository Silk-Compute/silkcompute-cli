import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { home, onPath, putBack, readText, removeFile, writeText } from '../files.js'
import { apiUrl } from '../models.js'
import { addToGoose, removeFromGoose } from './goose-config.js'
import { provider } from './shared.js'
import type { Agent } from './types.js'

const gooseDir = () => {
  const root = process.env.GOOSE_PATH_ROOT
  if (root && isAbsolute(root)) return join(root, 'config')
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config')
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'goose')
}
const configFile = () => join(gooseDir(), 'config.yaml')
const providerFile = () => join(gooseDir(), 'custom_providers', `${provider}.json`)

/** Goose prices tokens one at a time. */
const perToken = (perMillion: number) => Number((perMillion / 1e6).toPrecision(12))

// Our provider is a file of its own in Goose's custom_providers folder, read
// with the key from SILK_API_KEY. config.yaml changes only to make it the
// default when Goose has none.
export const goose: Agent = {
  id: 'goose',
  name: 'Goose',
  installed: () => onPath('goose') || existsSync(gooseDir()),
  configured: () => existsSync(providerFile()),
  add({ models, primary }) {
    const file = providerFile()
    const settings = {
      name: provider,
      engine: 'openai',
      display_name: 'Silk Compute',
      api_key_env: 'SILK_API_KEY',
      base_url: `${apiUrl}/v1/chat/completions`,
      // The models listed here, without asking the API.
      dynamic_models: false,
      models: models.map((model) => ({
        name: model.id,
        context_limit: model.context,
        ...(model.price
          ? {
              input_token_cost: perToken(model.price.input),
              output_token_cost: perToken(model.price.output),
              cache_read_token_cost: perToken(model.price.cachedInput),
            }
          : {}),
        supports_vision: model.images,
        reasoning: model.efforts.length > 0,
      })),
    }
    writeText(file, JSON.stringify(settings, null, 2) + '\n')
    const before = readText(configFile())
    const { text, isDefault } = addToGoose(before ?? '', models, primary)
    if (text !== (before ?? '')) writeText(configFile(), text)
    return { file, start: isDefault ? 'goose' : `goose session --provider ${provider} --model ${primary.id}` }
  },
  remove() {
    const text = readText(configFile())
    const left = text === null ? null : removeFromGoose(text)
    // A file holding nothing but what we wrote goes, as it came.
    if (left !== null) putBack(configFile(), left, !left.trim())
    return removeFile(providerFile()) || left !== null
  },
}
