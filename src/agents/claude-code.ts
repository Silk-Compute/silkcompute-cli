import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { exists, home, onPath, readText, removeFile, removeTree, writeText } from '../files.js'
import { apiUrl } from '../models.js'
import {
  followMcpServers,
  followSettings,
  holdsTheirs,
  linkShared,
  ownDir,
  readState,
  stateFile,
  unfollowMcpServers,
  unlinkShared,
  writeState,
} from './claude-code-carry.js'
import { removeCommands, writeCommands } from './claude-code-windows.js'
import { byOutputPrice, parseJson, smallestContext } from './shared.js'
import type { Agent } from './types.js'

// Claude Code sends every model to one base URL and saves a /model pick into
// its folder's settings.json, so ours gets a folder of its own: plain
// `claude` keeps the user's Claude models, login and settings, and
// `claude-silk` is their Claude Code on our models.
export const claudeDir = join(home, '.claude-silk')
export const claudeCommand = 'claude-silk'

/** Read before settings apply, so only the command that starts claude-silk can drop them. */
export const unsetAtStart = ['ANTHROPIC_UNIX_SOCKET', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR']

/**
 * Exported in the user's shell, each of these would send their key along
 * with ours, replace ours, pick a model we don't serve, or send requests to
 * another provider. An empty value in settings turns each off.
 */
const blanked = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_BETAS',
  'CLAUDE_CODE_EXTRA_BODY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_CUSTOM_MODEL_OPTION',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY',
]

/**
 * Claude Code prints a notice in `claude -p` for each model it doesn't know.
 * Handled like this one, ours send the same prompt, thinking and effort as
 * before, without the notice; it would ask for twice the output, so the cap
 * stays at what Claude Code asks of a model it doesn't know.
 */
const behavesAs = 'claude-opus-4-8'
const outputCap = 32_000

/** Picks that resolve through the ANTHROPIC_DEFAULT_*_MODEL slots, so to our models. */
const aliases = new Set(['default', 'best', 'opus', 'sonnet', 'haiku', 'fable', 'opusplan'])

export const claudeCode: Agent = {
  id: 'claude-code',
  name: 'Claude Code',
  installed: () => onPath('claude') || existsSync(join(home, '.claude')),
  configured: () => exists(join(claudeDir, 'settings.json')),
  add({ models, primary }) {
    const file = join(claudeDir, 'settings.json')
    const state = readState(claudeDir)
    const settings = parseJson(readText(file)) ?? {}
    const env = followSettings(settings, claudeDir, state)
    const sorted = byOutputPrice(models)
    const strongest = sorted.at(-1)!.id
    const ours: Record<string, string> = {
      ANTHROPIC_BASE_URL: apiUrl,
      ANTHROPIC_DEFAULT_MODEL: primary.id,
      ANTHROPIC_DEFAULT_FABLE_MODEL: strongest,
      ANTHROPIC_DEFAULT_OPUS_MODEL: strongest,
      ANTHROPIC_DEFAULT_SONNET_MODEL: primary.id,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: sorted[0].id,
      // Read as set even when empty, so it gets the small model instead.
      ANTHROPIC_SMALL_FAST_MODEL: sorted[0].id,
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(smallestContext(models)),
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(Math.min(outputCap, ...models.map((model) => model.maxOutput))),
      ...Object.fromEntries(blanked.map((name) => [name, ''])),
    }
    // Their installed plugins, read in place: claude-silk never writes there.
    const plugins = join(ownDir(claudeDir), 'plugins')
    if (existsSync(plugins)) ours.CLAUDE_CODE_PLUGIN_SEED_DIR = plugins
    for (const name of state.ourEnv) if (!(name in ours)) delete env[name]
    settings.env = Object.assign(env, ours)
    state.ourEnv = Object.keys(ours)
    // Claude Code runs it with /bin/sh, and on Windows with cmd.
    settings.apiKeyHelper = process.platform === 'win32' ? 'echo %SILK_API_KEY%' : 'echo $SILK_API_KEY'
    settings.modelPicker = {
      replaceBuiltInOptions: true,
      options: models.map((model) => ({ model: model.id, label: model.label, behavesAs })),
    }
    // A /model pick that is no longer on the list would fail every request.
    const pick = typeof settings.model === 'string' ? settings.model.replace(/\[1m\]$/, '') : null
    if (pick !== null && !aliases.has(pick) && !models.some((model) => model.id === pick)) delete settings.model
    writeText(file, JSON.stringify(settings, null, 2) + '\n', 0o600)
    linkShared(claudeDir, state)
    followMcpServers(claudeDir, state)
    let start = claudeCommand
    if (process.platform === 'win32') {
      const commands = writeCommands(claudeDir, unsetAtStart)
      state.commands = commands.files
      start = commands.start
    }
    writeState(claudeDir, state)
    return { file, start }
  },
  remove() {
    const state = readState(claudeDir)
    const commands = process.platform === 'win32' && removeCommands(state.commands)
    if (!existsSync(claudeDir)) return commands
    unlinkShared(claudeDir, state)
    // The rest is Claude Code's own. It goes with the folder, unless the
    // folder holds chat history or something a person made there.
    if (!holdsTheirs(claudeDir)) return removeTree(claudeDir) || commands
    unfollowMcpServers(claudeDir, state)
    removeFile(join(claudeDir, 'settings.json'))
    removeFile(stateFile(claudeDir))
    return true
  },
}
