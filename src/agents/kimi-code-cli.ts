import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToKimi, removeFromKimi } from './kimi-code-cli-config.js'
import type { Agent } from './types.js'

const kimiDir = () => process.env.KIMI_CODE_HOME ?? join(home, '.kimi-code')
const kimiFile = () => join(kimiDir(), 'config.toml')

// Kimi Code keeps every provider in config.toml and reads the key from
// SILK_API_KEY on each request (api_key_env), so no key is written down.
export const kimiCodeCli: Agent = {
  id: 'kimi-code-cli',
  name: 'Kimi Code CLI',
  installed: () => onPath('kimi') || existsSync(kimiDir()),
  configured: () => removeFromKimi(readText(kimiFile()) ?? '') !== null,
  add({ models, primary }) {
    const file = kimiFile()
    const { text, isDefault } = addToKimi(readText(file) ?? '', models, primary)
    writeText(file, text)
    return { file, start: isDefault ? 'kimi' : 'kimi, then pick a model with /model' }
  },
  remove() {
    const text = removeFromKimi(readText(kimiFile()) ?? '')
    if (text === null) return false
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(kimiFile(), text, text === '')
  },
}
