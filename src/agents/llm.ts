import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parseDocument } from 'yaml'

import { home, onPath, putBack, readText, tilde, writeText } from '../files.js'
import { hasBlock, keyName, llmName, modelEntries, withBlock, withoutBlock } from './llm-config.js'
import { parseJson, provider, setJsonc } from './shared.js'
import type { Agent } from './types.js'

// LLM keeps its settings in one folder: LLM_USER_PATH, else click's app
// folder for "io.datasette.llm". A model with its own api_base can only take
// a key stored in keys.json under the name its api_key_name gives, never one
// from the environment, so the key goes in keys.json, which LLM keeps
// readable by its owner alone.
const llmDir = () => {
  if (process.env.LLM_USER_PATH) return process.env.LLM_USER_PATH
  if (process.platform === 'win32') return join(process.env.APPDATA ?? home, 'io.datasette.llm')
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'io.datasette.llm')
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'io.datasette.llm')
}
const modelsFile = () => join(llmDir(), 'extra-openai-models.yaml')
const keysFile = () => join(llmDir(), 'keys.json')
const defaultFile = () => join(llmDir(), 'default_model.txt')

/** A JSON edit that keeps the file's CRLF line breaks when it has them. */
function editJson(text: string, path: string[], value: unknown) {
  const next = setJsonc(text, path, value)
  return text.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next
}

/** Writes the text, or removes a file we made when nothing is left in it. */
const save = (file: string, text: string) => putBack(file, text, !text.trim())

export const llm: Agent = {
  id: 'llm',
  name: 'LLM',
  installed: () => onPath('llm') || existsSync(llmDir()),
  configured: () => hasBlock(readText(modelsFile()) ?? ''),
  add({ models, primary, key }) {
    const file = modelsFile()
    const text = withBlock(readText(file) ?? '', modelEntries(models))
    let list: unknown
    try {
      const doc = parseDocument(text)
      list = doc.errors.length ? undefined : doc.toJS()
    } catch {
      list = undefined
    }
    if (!Array.isArray(list) || list.at(-1)?.model_id !== llmName(models.at(-1)!)) {
      throw new Error(`${tilde(file)} has an unexpected format, so it was skipped.`)
    }
    writeText(file, text)

    const keys = readText(keysFile())
    if (keys?.trim()) writeText(keysFile(), editJson(keys, [keyName], key))
    else writeText(keysFile(), JSON.stringify({ [keyName]: key }, null, 2) + '\n', 0o600)

    // Without a default_model.txt LLM starts on an OpenAI model, so ours
    // becomes the default only when there is no OpenAI key to run that on.
    const current = readText(defaultFile())?.trim() ?? ''
    const openaiKey = process.env.OPENAI_API_KEY || parseJson(keys)?.openai
    const isDefault = current.startsWith(`${provider}/`) || (!current && !openaiKey)
    // LLM writes this file without a line break.
    if (isDefault) writeText(defaultFile(), llmName(primary))
    return { file, start: isDefault ? 'llm chat' : `llm chat -m ${llmName(primary)}` }
  },
  remove() {
    const text = readText(modelsFile())
    if (text === null || !hasBlock(text)) return false
    save(modelsFile(), withoutBlock(text))

    const keys = readText(keysFile())
    const stored = parseJson(keys)
    if (keys !== null && stored?.[keyName] !== undefined) {
      const left = editJson(keys, [keyName], undefined)
      putBack(keysFile(), left, !Object.keys(parseJson(left) ?? {}).length)
    }

    // Ours went in only where the file was missing or empty.
    if (readText(defaultFile())?.trim().startsWith(`${provider}/`)) putBack(defaultFile(), '', true)
    return true
  },
}
