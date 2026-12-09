import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToHermes, removeFromHermes } from './hermes-config.js'
import { asLf, setEnvLine } from './shared.js'
import type { Agent } from './types.js'

// HERMES_HOME, else ~/.hermes, or %LOCALAPPDATA%\hermes on Windows, each
// with HERMES_DATA_DIR_SUFFIX after it (_platform_default_hermes_home in
// hermes_constants.py).
const hermesDir = () => {
  if (process.env.HERMES_HOME?.trim()) return process.env.HERMES_HOME
  const suffix = process.env.HERMES_DATA_DIR_SUFFIX ?? ''
  if (process.platform !== 'win32') return join(home, `.hermes${suffix}`)
  return join(process.env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local'), `hermes${suffix}`)
}
const hermesFile = () => join(hermesDir(), 'config.yaml')

export const hermes: Agent = {
  id: 'hermes',
  name: 'Hermes Agent',
  installed: () => onPath('hermes') || existsSync(hermesDir()),
  configured: () => removeFromHermes(asLf(readText(hermesFile())).text ?? '') !== null,
  add({ models, primary, key }) {
    const file = hermesFile()
    const { text: current, back } = asLf(readText(file))
    const { text, isDefault } = addToHermes(current ?? '', models, primary)
    writeText(file, back(text))
    // Hermes also runs as a service that doesn't see the shell's variables.
    setEnvLine(join(hermesDir(), '.env'), 'SILK_API_KEY', key)
    return { file, start: isDefault ? 'hermes' : 'hermes, then pick a model with /model' }
  },
  remove() {
    const { text: current, back } = asLf(readText(hermesFile()))
    const text = removeFromHermes(current ?? '')
    if (text === null) return false
    // A file that held only ours was one we created.
    putBack(hermesFile(), back(text), !text.trim())
    setEnvLine(join(hermesDir(), '.env'), 'SILK_API_KEY', null)
    return true
  },
}
