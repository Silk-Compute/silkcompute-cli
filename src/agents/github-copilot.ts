import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, putBack, readText, tilde, writeText } from '../files.js'
import {
  addToProviders,
  addToVsCode,
  freshGroups,
  freshProviders,
  removeFromProviders,
  removeFromVsCode,
} from './github-copilot-config.js'
import type { Agent } from './types.js'

// Two places: the Copilot CLI's providers.json, which reads the key from
// SILK_API_KEY through a command, and VS Code's Language Models file, whose
// keys live only in VS Code's own secret storage, so the user adds it there.
// Neither becomes the default: the user picks our models.

const copilotHome = () => process.env.COPILOT_HOME || join(home, '.copilot')
const providersFile = () => process.env.COPILOT_PROVIDERS_CONFIG || join(copilotHome(), 'providers.json')

/** VS Code's user folders, stable and Insiders. */
function vsCodeDirs() {
  const base =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env.APPDATA ?? join(home, 'AppData', 'Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? join(home, '.config'))
  return ['Code', 'Code - Insiders'].map((name) => join(base, name, 'User'))
}
const vsCodeFile = (dir: string) => join(dir, 'chatLanguageModels.json')

const cliInstalled = () => onPath('copilot') || existsSync(copilotHome())

// Run by the CLI before each request, through cmd.exe on Windows: a
// PowerShell $env:SILK_API_KEY exits 1 there.
const keyCommand = () => (process.platform === 'win32' ? 'echo %SILK_API_KEY%' : 'printenv SILK_API_KEY')

/** Every file we may have written, with how to take ours out and what is left when it was all ours. */
const written = () => [
  { file: providersFile(), remove: removeFromProviders, fresh: freshProviders },
  ...vsCodeDirs().map((dir) => ({ file: vsCodeFile(dir), remove: removeFromVsCode, fresh: freshGroups })),
]

const name = 'GitHub Copilot'

export const githubCopilot: Agent = {
  id: 'github-copilot',
  name,
  installed: () => cliInstalled() || vsCodeDirs().some((dir) => existsSync(join(dir, 'globalStorage', 'github.copilot-chat'))),
  configured: () => written().some(({ file, remove }) => withoutOurs(file, remove) !== null),
  add({ models }) {
    const editors = vsCodeDirs().filter(existsSync)
    const cli = cliInstalled() || !editors.length
    // Every file is worked out before any is written, so a broken one changes nothing.
    const changes = [
      ...(cli ? [{ file: providersFile(), text: addToProviders(readText(providersFile()), models, keyCommand()) }] : []),
      ...editors.map((dir) => ({ file: vsCodeFile(dir), text: addToVsCode(readText(vsCodeFile(dir)), models) })),
    ]
    for (const { file, text } of changes) writeText(file, text)

    const lines: string[] = []
    if (cli) {
      // A provider set in these variables replaces providers.json.
      const overridden = process.env.COPILOT_PROVIDER_BASE_URL && !process.env.COPILOT_PROVIDERS_CONFIG
      lines.push(`copilot, then pick a model with /model${overridden ? ' (clear COPILOT_PROVIDER_BASE_URL first)' : ''}`)
    }
    if (editors.length) lines.push('VS Code: open "Chat: Manage Language Models" and add your API key')
    return { file: changes.map((change) => tilde(change.file)).join(', '), start: lines.join('\n') }
  },
  remove() {
    let changed = false
    for (const { file, remove, fresh } of written()) {
      const next = withoutOurs(file, remove)
      if (next === null) continue
      changed = putBack(file, next, next === fresh) || changed
    }
    return changed
  },
}

/** The file without ours, or null when it has none of ours or can't be read as JSON. */
function withoutOurs(file: string, remove: (text: string) => string | null) {
  const text = readText(file)
  try {
    return text === null ? null : remove(text)
  } catch {
    return null
  }
}
