import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, removeFile, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { provider } from './shared.js'
import type { Agent } from './types.js'

// Junie CLI loads each custom model from its own JSON profile in
// <Junie home>/models, named by the file and picked as custom:<file name>.
// Our profiles are silkcompute-<model>.json, which we own whole, and Junie
// reads the key from SILK_API_KEY when it loads them.
//
// The default stays the user's: config.json's "model" did not start Junie
// on a custom model without a JetBrains sign-in (26.12.1), and what /model
// remembers is Junie's own state. --model works signed in or not.

const junieHome = () => process.env.JUNIE_HOME?.trim() || join(home, '.junie')
const modelsDir = () => join(junieHome(), 'models')

const prefix = `${provider}-`
const profileId = (model: Model) => prefix + model.id

/** The file names of our profiles. */
function ourProfiles() {
  try {
    return readdirSync(modelsDir()).filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
  } catch {
    return []
  }
}

function profile(model: Model) {
  const efforts = model.efforts
  return {
    id: model.id,
    displayName: model.label,
    providerName: 'Silk Compute',
    baseUrl: `${apiUrl}/v1/chat/completions`,
    apiType: 'OpenAICompletion',
    apiKey: '${SILK_API_KEY}',
    maxContextLength: model.context,
    // Sent as reasoning_effort; Junie offers them in /model and --effort.
    ...(efforts.length
      ? {
          efforts,
          defaultEffort: efforts.includes('high') ? 'high' : (efforts.find((level) => level !== 'none') ?? efforts[0]),
        }
      : {}),
  }
}

export const junie: Agent = {
  id: 'junie',
  name: 'Junie',
  installed: () => onPath('junie') || existsSync(junieHome()),
  configured: () => ourProfiles().length > 0,
  add({ models, primary }) {
    const wanted = new Set(models.map((model) => `${profileId(model)}.json`))
    for (const name of ourProfiles()) if (!wanted.has(name)) removeFile(join(modelsDir(), name))
    for (const model of models) {
      writeText(join(modelsDir(), `${profileId(model)}.json`), JSON.stringify(profile(model), null, 2) + '\n')
    }
    return {
      file: modelsDir(),
      start: `junie --model custom:${profileId(primary)}\nor pick one under Custom in /model`,
    }
  },
  remove() {
    const profiles = ourProfiles()
    for (const name of profiles) removeFile(join(modelsDir(), name))
    return profiles.length > 0
  },
}
