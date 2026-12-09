import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { addToOmp, removeFromOmp } from './oh-my-pi-config.js'
import { asLf, provider } from './shared.js'
import type { Agent } from './types.js'

// Oh My Pi, Pi's fork, reads custom providers from models.yml in its agent
// folder, ~/.omp/agent (PI_CONFIG_DIR renames .omp), and the key from the
// variable the file names.

const ompDir = () => join(home, process.env.PI_CONFIG_DIR?.trim() || '.omp')
const modelsFile = () => join(ompDir(), 'agent', 'models.yml')

export const ohMyPi: Agent = {
  id: 'oh-my-pi',
  name: 'Oh My Pi',
  installed: () => onPath('omp') || existsSync(ompDir()),
  configured: () => removeFromOmp(asLf(readText(modelsFile())).text ?? '') !== null,
  add({ models, primary }) {
    const file = modelsFile()
    const { text, back } = asLf(readText(file))
    writeText(file, back(addToOmp(text ?? '', models)))
    return { file, start: `omp --model ${provider}/${primary.id}` }
  },
  remove() {
    const file = modelsFile()
    const { text, back } = asLf(readText(file))
    const left = removeFromOmp(text ?? '')
    if (left === null) return false
    // A file holding nothing but ours goes, as it came.
    putBack(file, back(left), left.trim() === '')
    return true
  },
}
