import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writePrivate } from '../files.js'
import { apiUrl } from '../models.js'
import { parseJson, provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Xum, which was called Mux, lists custom endpoints in providers.jsonc in its
// home folder. A custom provider can't read the key from the environment, only
// from the file or a key file, so the key goes in providers.jsonc, which Xum
// keeps readable by its owner alone. Xum keeps the default model in its app
// state, not in a file it documents, so the user's default stays and ours is
// picked by name.

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Xum's home as getXumHome() resolves it: XUM_ROOT, else ~/.xum, else the older ~/.mux and ~/.cmux. */
function xumHome() {
  const root = process.env.XUM_ROOT?.trim() || process.env.MUX_ROOT?.trim()
  if (root) return root
  return ['.xum', '.mux', '.cmux'].map((name) => join(home, name)).find(isDir) ?? join(home, '.xum')
}
const providersFile = () => join(xumHome(), 'providers.jsonc')

/** The file we start when there is none. */
const fresh = '{}\n'

export const mux: Agent = {
  id: 'mux',
  name: 'Xum',
  installed: () => onPath('xum') || onPath('mux') || existsSync(xumHome()),
  configured: () => Boolean(parseJson(readText(providersFile()))?.[provider]),
  add({ models, primary, key }) {
    const file = providersFile()
    const before = readText(file) ?? fresh
    const entry = {
      providerType: 'openai-compatible',
      displayName: 'Silk Compute',
      baseUrl: `${apiUrl}/v1`,
      apiKey: key,
      models: models.map((model) => ({ id: model.id, contextWindowTokens: model.context })),
    }
    // An empty file is written out whole, laid out as Xum writes it.
    const empty = !Object.keys(parseJson(before) ?? {}).length
    const text = empty ? setJsonc(before, [], { [provider]: entry }) : setJsonc(before, [provider], entry)
    writePrivate(file, text)
    // The command line, when it's installed, takes the model by name.
    const cli = onPath('xum') ? 'xum' : onPath('mux') ? 'mux' : null
    const run = cli ? `\n${cli} run -m ${provider}:${primary.id} "<task>"` : ''
    return { file, start: `Xum, then pick a Silk Compute model${run}` }
  },
  remove() {
    const file = providersFile()
    const text = readText(file)
    if (!text || !parseJson(text)?.[provider]) return false
    const left = setJsonc(text, [provider], undefined)
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, left, left.replace(/\s/g, '') === fresh.replace(/\s/g, ''))
  },
}
