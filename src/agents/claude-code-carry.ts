import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { copyFile, exists, home, link, readText, removeFile, writeText } from '../files.js'
import { parseJson, setJsonc } from './shared.js'

// claude-silk keeps its own folder, so a /model pick, a login and the chat
// history stay apart from the user's Claude Code. Everything else they set up
// comes along: folders and files are linked, so they stay current; settings
// keys and user MCP servers are copied on every run, minus whatever picks a
// model or a login.

type Json = Record<string, any>

/** The user's own Claude Code folder, as Claude Code resolves it. */
export function ownDir(silkDir: string) {
  const set = process.env.CLAUDE_CONFIG_DIR
  return set && resolve(set) !== silkDir ? resolve(set) : join(home, '.claude')
}

/** Their ~/.claude.json, which holds the user-scope MCP servers. */
function ownConfig(silkDir: string) {
  const set = process.env.CLAUDE_CONFIG_DIR
  const file = join(set && resolve(set) !== silkDir ? resolve(set) : home, '.claude.json')
  return existsSync(file) ? file : join(ownDir(silkDir), '.config.json')
}

/** Made by the user and found through Claude Code's folder; no session writes them on its own. */
const shared = ['CLAUDE.md', 'rules', 'skills', 'agents', 'commands', 'output-styles', 'workflows', 'themes', 'hooks', 'keybindings.json']

/** Settings that pick a model or a login, or that only an organization's policy reads. */
const neverCopied = new Set([
  'model', 'availableModels', 'enforceAvailableModels', 'availableModelsMatch', 'deniedModels', 'modelOverrides',
  'modelPicker', 'modelPricing', 'modelCatalogUrl', 'modelCatalogPublicKey', 'modelSettings', 'fallbackModel',
  'advisorModel', 'fastMode', 'fastModePerSessionOptIn', 'switchModelsOnFlag',
  'apiKeyHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper',
  'forceLoginMethod', 'forceLoginGatewayUrl', 'forceLoginOrgUUID', 'gatewayInternalNetworks',
  'allowNestedModelAccessUnderForceLogin', 'allowedProviders', 'allowedAdminConsoleOrgUUIDs', 'forceRemoteSettingsRefresh',
  'policyHelper', 'policyHelpers', 'parentSettingsBehavior', 'managedSourcesBehavior',
  'env',
])

/** env entries that pick a provider, a model, a login or the folders behind them. */
function envCopied(name: string) {
  return !(
    /^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_BEARER_TOKEN_)/.test(name) ||
    /^CLAUDE_CODE_SKIP_\w+_AUTH$|_FILE_DESCRIPTOR$|^CLAUDE_CODE_(OAUTH_|SESSION_ACCESS_TOKEN)/.test(name) ||
    [
      'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL', 'CLAUDE_CODE_EXTRA_BODY',
      'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR',
    ].includes(name)
  )
}

/**
 * What an earlier run did, so the next one follows the user's changes and
 * remove takes out only ours. Values are kept as hashes: no copied secret
 * lands here.
 */
export interface State {
  settings: Record<string, string>
  env: Record<string, string>
  ourEnv: string[]
  mcpServers: Record<string, string>
  /** Files copied where a link needs admin rights (Windows). */
  copies: Record<string, string>
  commands: string[]
}

export const stateFile = (silkDir: string) => join(silkDir, 'silkcompute.json')

export function readState(silkDir: string): State {
  const saved = parseJson(readText(stateFile(silkDir))) ?? {}
  return { settings: {}, env: {}, ourEnv: [], mcpServers: {}, copies: {}, commands: [], ...saved }
}

export function writeState(silkDir: string, state: State) {
  writeText(stateFile(silkDir), JSON.stringify(state, null, 2) + '\n', 0o600)
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex').slice(0, 16)

/**
 * Brings the user's values into `target`, entry by entry, over what an earlier
 * run copied (`base`): one the user changed in their own Claude Code wins,
 * one changed only in claude-silk stays. Returns the new base.
 */
function follow(target: Json, theirs: Json, base: Record<string, string>) {
  for (const key of new Set([...Object.keys(base), ...Object.keys(theirs)])) {
    const was = base[key]
    const changedHere = was !== undefined && hash(target[key]) !== was
    if (key in theirs) {
      if (hash(theirs[key]) !== was || !changedHere) target[key] = theirs[key]
    } else if (!changedHere) delete target[key]
  }
  return Object.fromEntries(Object.entries(theirs).map(([key, value]) => [key, hash(value)]))
}

/** The user's settings, minus what picks a model or a login, merged into ours. */
export function followSettings(settings: Json, silkDir: string, state: State) {
  const theirs = parseJson(readText(join(ownDir(silkDir), 'settings.json'))) ?? {}
  const keys = Object.fromEntries(Object.entries(theirs).filter(([key]) => !neverCopied.has(key)))
  state.settings = follow(settings, keys, state.settings)
  const env = typeof theirs.env === 'object' && theirs.env ? theirs.env : {}
  const ownEnv: Json = typeof settings.env === 'object' && settings.env ? settings.env : {}
  state.env = follow(ownEnv, Object.fromEntries(Object.entries(env).filter(([name]) => envCopied(name))), state.env)
  return ownEnv
}

/** The user-scope MCP servers from their ~/.claude.json, merged into claude-silk's. */
export function followMcpServers(silkDir: string, state: State) {
  const theirs = parseJson(readText(ownConfig(silkDir)))
  const servers: Json = theirs?.mcpServers && typeof theirs.mcpServers === 'object' ? theirs.mcpServers : {}
  const file = join(silkDir, '.claude.json')
  const text = readText(file)
  if (text === null) {
    if (!Object.keys(servers).length && !theirs?.hasCompletedOnboarding) return
    // Claude Code fills in the rest on first start. Onboarding already done in
    // their own Claude Code isn't asked again.
    const fresh = { ...(theirs?.hasCompletedOnboarding && { hasCompletedOnboarding: true }), mcpServers: servers }
    state.mcpServers = Object.fromEntries(Object.entries(servers).map(([name, value]) => [name, hash(value)]))
    writeText(file, JSON.stringify(fresh, null, 2) + '\n', 0o600)
    return
  }
  // Claude Code's own file: edit only the servers, keep the rest as it wrote it.
  const config = parseJson(text) ?? {}
  const current: Json = { ...config.mcpServers }
  const next = { ...current }
  state.mcpServers = follow(next, servers, state.mcpServers)
  let edited = text
  for (const name of new Set([...Object.keys(current), ...Object.keys(next)])) {
    if (hash(current[name]) !== hash(next[name])) edited = setJsonc(edited, ['mcpServers', name], next[name])
  }
  writeText(file, edited)
}

/** Takes out the MCP servers we copied and claude-silk didn't change since. */
export function unfollowMcpServers(silkDir: string, state: State) {
  const file = join(silkDir, '.claude.json')
  const text = readText(file)
  const servers = parseJson(text)?.mcpServers
  if (text === null || !servers) return
  let edited = text
  for (const [name, was] of Object.entries(state.mcpServers)) {
    if (name in servers && hash(servers[name]) === was) edited = setJsonc(edited, ['mcpServers', name], undefined)
  }
  if (Object.keys(parseJson(edited)?.mcpServers ?? {}).length === 0) edited = setJsonc(edited, ['mcpServers'], undefined)
  writeText(file, edited)
}

/** Whether `path` is a link (or Windows junction) to `target`. */
function linksTo(path: string, target: string) {
  try {
    if (!lstatSync(path).isSymbolicLink()) return false
    const to = readlinkSync(path).replace(/^\\\\\?\\/, '')
    const same = (a: string, b: string) =>
      process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)
    return same(resolve(dirname(path), to), target)
  } catch {
    return false
  }
}

const fileHash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

/**
 * Links each shared folder and file of theirs into claude-silk's folder.
 * Windows makes folder junctions without admin rights but not file links,
 * so files there are copies, refreshed on every run. Something claude-silk
 * already has of its own is left as it is.
 */
export function linkShared(silkDir: string, state: State) {
  const own = ownDir(silkDir)
  for (const name of shared) {
    const source = join(own, name)
    const target = join(silkDir, name)
    let isDir: boolean
    try {
      isDir = statSync(source).isDirectory()
    } catch {
      // Gone from their folder: take our link or untouched copy out with it.
      if (linksTo(target, source)) removeFile(target)
      else if (state.copies[name] && exists(target) && fileHash(target) === state.copies[name]) removeFile(target)
      delete state.copies[name]
      continue
    }
    if (process.platform === 'win32' && !isDir) {
      const copied = state.copies[name]
      if (exists(target) && (!copied || fileHash(target) !== copied)) continue
      if (!exists(target) || fileHash(source) !== copied) copyFile(source, target)
      // The copy as it is now, which is the source either way.
      state.copies[name] = fileHash(source)
      continue
    }
    if (linksTo(target, source) || exists(target)) continue
    link(source, target, isDir)
  }
}

/** Takes out our links and the copies claude-silk didn't change. */
export function unlinkShared(silkDir: string, state: State) {
  const own = ownDir(silkDir)
  for (const name of shared) {
    const target = join(silkDir, name)
    if (linksTo(target, join(own, name))) removeFile(target)
    else if (state.copies[name] && exists(target) && fileHash(target) === state.copies[name]) removeFile(target)
  }
}

/** Whether claude-silk's folder holds anything a person made there: chat history, a login, their own files. */
export function holdsTheirs(silkDir: string) {
  const conversations = (() => {
    try {
      return readdirSync(join(silkDir, 'projects')).length > 0
    } catch {
      return false
    }
  })()
  return conversations || ['history.jsonl', '.credentials.json', ...shared].some((name) => exists(join(silkDir, name)))
}
