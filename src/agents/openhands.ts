import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, readText, removeFile, writePrivate } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { parseJson, setJsonc } from './shared.js'
import type { Agent } from './types.js'

const openhandsDir = () => process.env.OPENHANDS_PERSISTENCE_DIR ?? join(home, '.openhands')
const settingsFile = () => join(openhandsDir(), 'agent_settings.json')

// agent_settings.json has no way to read the key from the environment (an
// api_key of os.environ/SILK_API_KEY goes out as it is written), so the key
// goes in the file, as OpenHands' own setup saves it, private to the user.
const baseUrl = `${apiUrl}/v1`

const isOurs = (settings: Record<string, any> | null) => settings?.llm?.base_url === baseUrl

function llm(model: Model, usage: string, key: string) {
  return {
    model: `openai/${model.id}`,
    api_key: key,
    base_url: baseUrl,
    usage_id: usage,
    max_input_tokens: model.context,
    max_output_tokens: model.maxOutput,
    reasoning_effort: model.efforts.length ? 'high' : null,
  }
}

// OpenHands holds one model in agent_settings.json. Ours goes there only when
// the user has none; otherwise their file stays as it is and our model is
// picked for a run with the environment variables OpenHands reads.
export const openhands: Agent = {
  id: 'openhands',
  name: 'OpenHands',
  installed: () => onPath('openhands') || existsSync(openhandsDir()),
  configured: () => isOurs(parseJson(readText(settingsFile()))),
  add({ models, primary, key }) {
    const file = settingsFile()
    const text = readText(file)
    const settings = parseJson(text)
    let next: string
    if (text === null) {
      // What the CLI's own first-run setup saves, with our model.
      const agent = {
        llm: llm(primary, 'agent', key),
        system_prompt_kwargs: { cli_mode: true },
        condenser: { kind: 'LLMSummarizingCondenser', llm: llm(primary, 'condenser', key), max_size: 80, keep_first: 4 },
      }
      next = JSON.stringify(agent, null, 2) + '\n'
    } else if (isOurs(settings)) {
      // Already ours: the key, and a model no longer served, change.
      const current = String(settings!.llm.model).replace(/^openai\//, '')
      const update: Record<string, unknown> = { api_key: key }
      if (!models.some((model) => model.id === current)) {
        Object.assign(update, { model: `openai/${primary.id}`, max_input_tokens: primary.context, max_output_tokens: primary.maxOutput })
      }
      next = text
      for (const path of [['llm'], ...(isOurs(settings!.condenser) ? [['condenser', 'llm']] : [])]) {
        for (const [name, value] of Object.entries(update)) next = setJsonc(next, [...path, name], value)
      }
    } else {
      return {
        file,
        start: `LLM_MODEL=openai/${primary.id} LLM_BASE_URL=${baseUrl} LLM_API_KEY=$SILK_API_KEY openhands --override-with-envs`,
      }
    }
    writePrivate(file, next)
    return { file, start: 'openhands' }
  },
  remove() {
    const file = settingsFile()
    return isOurs(parseJson(readText(file))) && removeFile(file)
  },
}
