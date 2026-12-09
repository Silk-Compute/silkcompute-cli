import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToMinimax, removeFromMinimax } from './minimax-code-config.js'
import type { Agent } from './types.js'

// MiniMax Code (mcode) keeps its settings in config.yaml in its data folder,
// where providers of the user's own go under custom_provider. It reads the
// key from SILK_API_KEY through a ${VAR} reference on each request, so no key
// is written down.

function minimaxDir() {
  const dir = process.env.MINIMAX_DATA_DIR?.trim() || process.env.MAVIS_DATA_DIR?.trim()
  if (dir) return dir
  const profile = process.env.MINIMAX_PROFILE
  return join(home, profile && profile !== 'default' ? `.minimax-${profile}` : '.minimax')
}
const minimaxFile = () => join(minimaxDir(), 'config.yaml')

/** Whether someone is signed in to a MiniMax account: its sign-in leaves an auth.json under auth. */
function signedIn(dir = join(minimaxDir(), 'auth')): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some((entry) =>
      entry.isDirectory() ? signedIn(join(dir, entry.name)) : entry.name === 'auth.json',
    )
  } catch {
    return false
  }
}

export const minimaxCode: Agent = {
  id: 'minimax-code',
  name: 'MiniMax Code',
  installed: () => onPath('mcode') || existsSync(minimaxFile()),
  configured: () => removeFromMinimax(readText(minimaxFile()) ?? '') !== null,
  add({ models, primary }) {
    const file = minimaxFile()
    const { text, isDefault } = addToMinimax(readText(file) ?? '', models, primary, signedIn())
    // MiniMax Code keeps the file readable by its owner alone.
    writeText(file, text, 0o600)
    return { file, start: isDefault ? 'mcode' : 'mcode, then pick a model with /model' }
  },
  remove() {
    const text = removeFromMinimax(readText(minimaxFile()) ?? '')
    if (text === null) return false
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(minimaxFile(), text, text === '')
  },
}
