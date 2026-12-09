import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, removeFile, writeText } from '../files.js'
import { apiUrl, type Model } from '../models.js'
import { parseJson, provider } from './shared.js'
import type { Agent } from './types.js'

// Crush runs every script in its plugins folder when it starts, so our
// provider is a file of its own and the user's crushrc and crush.json stay as
// they are. The plugin picks no model, since a plugin overrides the pick Crush
// saves when the user changes models. With no Crush config at all, a crushrc
// of two lines makes ours the default; without it Crush would ask for a model
// on first start.

const configDir = () =>
  process.env.CRUSH_GLOBAL_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'crush')
const pluginsDir = () => join(configDir(), 'plugins')
const pluginFile = () => join(pluginsDir(), `${provider}.sh`)
const rcFile = () => join(configDir(), 'crushrc')
const systemFile = '/etc/crush/crush.json'

const rcNote = '# Written by npx silkcompute: Crush starts on Silk Compute. npx silkcompute remove takes it out.'
const rcBlock = new RegExp(`^${rcNote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nmodel large ${provider}/\\S+\\n`, 'm')

/** Where Crush saves the model picked in it and the keys pasted into it. */
function dataFile() {
  if (process.env.CRUSH_GLOBAL_DATA) return join(process.env.CRUSH_GLOBAL_DATA, 'crush.json')
  if (process.env.XDG_DATA_HOME) return join(process.env.XDG_DATA_HOME, 'crush', 'crush.json')
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'crush', 'crush.json')
  }
  return join(home, '.local', 'share', 'crush', 'crush.json')
}

export const crush: Agent = {
  id: 'crush',
  name: 'Crush',
  installed: () => onPath('crush') || existsSync(configDir()),
  configured: () => existsSync(pluginFile()),
  add({ models, primary }) {
    const file = pluginFile()
    const rc = readText(rcFile())
    const block = `${rcNote}\nmodel large ${provider}/${primary.id}\n`
    if (rc !== null && rcBlock.test(rc)) writeText(rcFile(), rc.replace(rcBlock, block))
    else if (rc === null && !hasConfig()) writeText(rcFile(), block)
    writeText(file, plugin(models, primary))
    return { file, start: startsOnOurs() ? 'crush' : 'crush, then pick a model with ctrl+l' }
  },
  remove() {
    const rc = readText(rcFile())
    if (rc !== null && rcBlock.test(rc)) {
      const left = rc.replace(rcBlock, '')
      putBack(rcFile(), left, left === '')
    }
    return removeFile(pluginFile())
  },
}

/** Any config Crush counts as the user's own; without one it asks for a model on start. */
const hasConfig = () =>
  [join(configDir(), 'crush.json'), rcFile(), dataFile(), systemFile].some(
    (file) => (readText(file) ?? '').trim() !== '',
  )

function plugin(models: Model[], primary: Model) {
  const ordered = [primary, ...models.filter((model) => model.id !== primary.id)]
  const lines = [
    '# Silk Compute for Crush, written by npx silkcompute. npx silkcompute remove deletes it.',
    `provider add ${provider} --name 'Silk Compute' --type completions \\`,
    `  --base-url ${quote(apiUrl)} --api-key "$SILK_API_KEY"`,
  ]
  for (const model of ordered) {
    const flags = [
      `--name ${quote(model.label)}`,
      `--context-window ${model.context}`,
      `--default-max-tokens ${model.maxOutput}`,
      ...(model.images ? ['--supports-images true'] : []),
      ...(model.efforts.length
        ? [
            '--thinking toggleable',
            ...model.efforts.map((level) => `--reasoning-level ${level}`),
            `--reasoning-effort ${defaultEffort(model.efforts)}`,
          ]
        : []),
      ...(model.price
        ? [
            `--price-input ${model.price.input}`,
            `--price-output ${model.price.output}`,
            `--price-cache-hit ${model.price.cachedInput}`,
          ]
        : []),
    ]
    const continued = flags.map((flag, index) => `  ${flag}${index < flags.length - 1 ? ' \\' : ''}`)
    lines.push('', `model add ${provider}/${model.id} \\`, ...continued)
  }
  return lines.join('\n') + '\n'
}

/** Effort sent until the user picks one: high, else the first that reasons. */
const defaultEffort = (efforts: string[]) =>
  efforts.includes('high') ? 'high' : (efforts.find((level) => level !== 'none') ?? efforts[0])

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Whether Crush starts on our model: nothing else picked or set up in its
 * config, its data, other plugins or a provider key in the environment.
 */
function startsOnOurs() {
  let plugins: string[] = []
  try {
    plugins = readdirSync(pluginsDir()).filter((name) => name.endsWith('.sh') && name !== `${provider}.sh`)
  } catch {}
  // Highest first: plugins, the pick saved in Crush, then the user's config.
  const sources = [
    ...plugins.map((name) => ({ file: join(pluginsDir(), name), shell: true })),
    { file: dataFile(), shell: false },
    { file: rcFile(), shell: true },
    { file: join(configDir(), 'crush.json'), shell: false },
    { file: systemFile, shell: false },
  ]
  let others = false
  for (const { file, shell } of sources) {
    const text = readText(file) ?? ''
    if (shell) {
      const large = text.match(/^\s*model\s+large\s+([^\s/]+)\//m)?.[1]
      if (large) return large === provider
      others ||= new RegExp(`^\\s*provider\\s+add\\s+(?!${provider}\\s)\\S`, 'm').test(text)
    } else {
      const config = parseJson(text)
      const large = config?.models?.large?.provider
      if (large) return large === provider
      others ||= Object.keys(config?.providers ?? {}).some((id) => id !== provider)
    }
  }
  if (others) return false
  // Crush also sets up a provider whose key is in the environment, OPENAI_API_KEY and the like.
  return !Object.keys(process.env).some(
    (name) => name !== 'SILK_API_KEY' && process.env[name] && /_API_KEY$|^HF_TOKEN$|^VERTEXAI_PROJECT$/.test(name),
  )
}
