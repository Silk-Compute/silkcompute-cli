import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { parse } from 'jsonc-parser'

import { home, onPath, putBack, readText, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { setJsonc } from './shared.js'
import type { Agent } from './types.js'

// Zed names a compatible provider's key variable after it, "<NAME>_API_KEY",
// and reads it when it starts. So the provider is "Silk", which reads
// SILK_API_KEY, and Zed needs no key of its own.
const name = 'Silk'
const providerPath = ['language_models', 'openai_compatible', name]
/** Where Zed keeps a model choice, which may name ours once the user picks it. */
const choices = ['default_model', 'inline_assistant_model', 'commit_message_model', 'thread_summary_model', 'subagent_model', 'compaction_model']

/** The file we start when there is none. */
const fresh = '{}\n'

// Zed's own paths: ~/.config/zed everywhere but Windows, XDG on Linux.
const zedDir = () =>
  process.platform === 'win32'
    ? join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Zed')
    : process.platform === 'darwin'
      ? join(home, '.config', 'zed')
      : join(process.env.FLATPAK_XDG_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'zed')
const zedFile = () => join(zedDir(), 'settings.json')

const settings = (text: string | null) => (text ? parse(text) : null) ?? {}

/** The levels Zed may send, none aside: Zed sends none itself when thinking is off. */
const thinking = (model: Model) => model.efforts.filter((level) => level !== 'none')

export const zed: Agent = {
  id: 'zed',
  name: 'Zed',
  installed: () =>
    onPath('zed') || onPath('zeditor') || existsSync(zedDir()) || existsSync('/Applications/Zed.app'),
  configured: () => Boolean(settings(readText(zedFile())).language_models?.openai_compatible?.[name]),
  add({ models, primary }) {
    const file = zedFile()
    const existing = readText(file)?.trim() ? readText(file)! : null
    let text = existing ?? fresh
    text = setJsonc(text, providerPath, {
      api_url: apiUrl,
      available_models: models.map((model) => {
        const levels = thinking(model)
        return {
          name: model.id,
          display_name: model.label,
          max_tokens: model.context,
          max_output_tokens: model.maxOutput,
          // The level a thread starts on; Zed lets the user pick another.
          ...(levels.length ? { reasoning_effort: levels.includes('high') ? 'high' : levels.at(-1) } : {}),
          capabilities: {
            tools: true,
            images: model.images,
            parallel_tool_calls: true,
            prompt_cache_key: false,
            // Sends the model's reasoning back as reasoning_content, not as reply text.
            interleaved_reasoning: true,
          },
        }
      }),
    })
    const current = settings(text).agent?.default_model
    const ours = current?.provider === name
    if (!current || (ours && !models.some((model) => model.id === current.model))) {
      text = setJsonc(text, ['agent', 'default_model'], {
        provider: name,
        model: primary.id,
        ...(thinking(primary).length ? { enable_thinking: true } : {}),
      })
    }
    // A new file is all ours, so it is laid out whole.
    if (!existing) text = JSON.stringify(parse(text), null, 2) + '\n'
    writeText(file, text)
    const isDefault = settings(text).agent?.default_model?.provider === name
    return { file, start: isDefault ? 'zed, then open the Agent Panel' : `zed, then pick a ${name} model in the Agent Panel` }
  },
  remove() {
    const file = zedFile()
    let text = readText(file)
    if (!text || !settings(text).language_models?.openai_compatible?.[name]) return false
    const agent = settings(text).agent ?? {}
    for (const key of choices) {
      if (agent[key]?.provider === name) text = setJsonc(text, ['agent', key], undefined)
    }
    const favorites: unknown[] = Array.isArray(agent.favorite_models) ? agent.favorite_models : []
    for (let index = favorites.length - 1; index >= 0; index--) {
      if ((favorites[index] as { provider?: string })?.provider === name) {
        // jsonc-parser takes a number for an array item.
        text = setJsonc(text, ['agent', 'favorite_models', index as unknown as string], undefined)
      }
    }
    text = setJsonc(text, providerPath, undefined)
    // The sections we brought, gone once empty.
    for (const path of [['agent'], ['language_models', 'openai_compatible'], ['language_models']]) {
      const value = path.reduce<any>((node, key) => node?.[key], settings(text))
      if (value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) {
        text = setJsonc(text, path, undefined)
      }
    }
    // A file holding nothing but what we wrote goes, as it came.
    return putBack(file, text, text.replace(/\s/g, '') === fresh.replace(/\s/g, ''))
  },
}
