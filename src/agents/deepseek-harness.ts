import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { exists, home, readText, writeText } from '../files.js'
import { addToDsh, removeFromDsh } from './deepseek-harness-config.js'
import { asLf, parseJson, setEnvLine } from './shared.js'
import type { Agent } from './types.js'

// DeepSeek Harness (dsh) keeps everything in $DSH_HOME, else ~/.dsh: the
// desktop app, `dsh web` and the command line alike. Each profile there gets
// our models (see deepseek-harness-config.ts), and the key goes in its home
// .env, which dsh reads for keys that aren't set anywhere else, also when the
// desktop app starts without the shell's variables.

const dshHome = () => process.env.DSH_HOME?.trim() || join(home, '.dsh')
const profilesDir = () => join(dshHome(), 'profiles')

/** Each profile's patch file; not the bare SDK one, which has no model entry. */
function patchFiles() {
  let names: string[]
  try {
    names = readdirSync(profilesDir(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
  return names
    .filter((name) => {
      const bundles = parseJson(readText(join(profilesDir(), name, 'package.json')))?.dsh?.profile?.bundles
      return Array.isArray(bundles) && !bundles.includes('@deepseek-ai/dsh-sdk-minimal')
    })
    .map((name) => join(profilesDir(), name, 'cordis.patch.yml'))
    .filter((file) => exists(file))
}

export const deepseekHarness: Agent = {
  id: 'deepseek-harness',
  name: 'DeepSeek Harness',
  // Not by the dsh command alone: the older distributed shell has that name too.
  installed: () => patchFiles().length > 0,
  configured: () => patchFiles().some((file) => removeFromDsh(asLf(readText(file)).text ?? '') !== null),
  add({ models, key }) {
    const files = patchFiles()
    if (!files.length) {
      throw new Error('DeepSeek Harness has no profile yet. Open it once (the desktop app, or dsh web), then run this again.')
    }
    for (const file of files) {
      const { text, back } = asLf(readText(file))
      writeText(file, back(addToDsh(text ?? '', models)))
    }
    setEnvLine(join(dshHome(), '.env'), 'SILK_API_KEY', key)
    return { file: files[0], start: 'DeepSeek Harness, then pick a Silk Compute model' }
  },
  remove() {
    let removed = false
    for (const file of patchFiles()) {
      const { text, back } = asLf(readText(file))
      const left = removeFromDsh(text ?? '')
      if (left === null) continue
      writeText(file, back(left))
      removed = true
    }
    setEnvLine(join(dshHome(), '.env'), 'SILK_API_KEY', null)
    return removed
  },
}
