import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToGrok, alias, removeFromGrok } from './grok-config.js'
import type { Agent } from './types.js'

// GROK_HOME, else ~/.grok on every system (%USERPROFILE%\.grok on Windows),
// as Grok's installers resolve it.
const grokDir = () => process.env.GROK_HOME?.trim() || join(home, '.grok')
const grokFile = () => join(grokDir(), 'config.toml')

// Grok Build takes custom models from [model.<id>] tables in config.toml and
// reads the key from SILK_API_KEY on each request (env_key), so no key is
// written down and no xAI sign-in is needed for our models.
export const grok: Agent = {
  id: 'grok',
  name: 'Grok Build',
  installed: () => onPath('grok') || existsSync(grokDir()),
  configured: () => removeFromGrok(readText(grokFile()) ?? '') !== null,
  add({ models, primary }) {
    const file = grokFile()
    const { text, isDefault } = addToGrok(readText(file) ?? '', models, primary)
    writeText(file, text)
    return { file, start: isDefault ? 'grok' : `grok -m ${alias(primary)}` }
  },
  remove() {
    const text = removeFromGrok(readText(grokFile()) ?? '')
    if (text === null) return false
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(grokFile(), text, text === '')
  },
}
