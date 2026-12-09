import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToVibe, removeFromVibe } from './mistral-vibe-config.js'
import { asLf } from './shared.js'
import type { Agent } from './types.js'

const vibeHome = () => process.env.VIBE_HOME || join(home, '.vibe')
const vibeFile = () => join(vibeHome(), 'config.toml')

export const mistralVibe: Agent = {
  id: 'mistral-vibe',
  name: 'Mistral Vibe',
  installed: () => onPath('vibe') || existsSync(vibeHome()),
  configured: () => removeFromVibe(asLf(readText(vibeFile())).text ?? '') !== null,
  add({ models, primary }) {
    const file = vibeFile()
    const { text: current, back } = asLf(readText(file))
    const { text, isDefault } = addToVibe(current ?? '', models, primary)
    writeText(file, back(text))
    return { file, start: isDefault ? 'vibe' : `vibe --model ${primary.id}` }
  },
  remove() {
    const file = vibeFile()
    const { text: current, back } = asLf(readText(file))
    const text = removeFromVibe(current ?? '')
    if (text === null) return false
    // A file holding nothing but what we wrote goes, as it came.
    putBack(file, back(text), text === '')
    return true
  },
}
