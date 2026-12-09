import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'

import { claudeCommand, claudeDir, unsetAtStart } from './agents/claude-code.js'
import { home, putBack, readText, writeText } from './files.js'

// One block in the user's shell profile holds the key and the claude-silk
// command, so a later run replaces it and `remove` takes it out whole.

const start = '# >>> silkcompute >>>'
const end = '# <<< silkcompute <<<'

export interface Profile {
  file: string
  fish: boolean
}

/** The profile new terminals read, or null where we don't write one (Windows). */
export function shellProfile(): Profile | null {
  if (process.platform === 'win32') return null
  const shell = basename(process.env.SHELL ?? '')
  if (shell === 'fish') {
    const dir = join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'fish', 'conf.d')
    return { file: join(dir, 'silkcompute.fish'), fish: true }
  }
  if (shell === 'zsh') return { file: join(process.env.ZDOTDIR ?? home, '.zshrc'), fish: false }
  if (shell === 'bash') {
    if (process.platform !== 'darwin') return { file: join(home, '.bashrc'), fish: false }
    // macOS terminals start login shells, which read .bash_profile, or .profile without one.
    const profile = join(home, '.profile')
    const file = !existsSync(join(home, '.bash_profile')) && existsSync(profile) ? profile : join(home, '.bash_profile')
    return { file, fish: false }
  }
  return { file: join(home, '.profile'), fish: false }
}

/** The key saved in our block by an earlier run, if any. */
export function savedKey(profile: Profile) {
  const block = currentBlock(readText(profile.file) ?? '')
  return block?.match(/SILK_API_KEY[= ]"([^"]+)"/)?.[1] ?? null
}

/**
 * Writes our block: the key when there is one to save, and claude-silk when
 * Claude Code is set up. Returns whether the file changed.
 */
export function writeBlock(profile: Profile, { key, claude }: { key: string | null; claude: boolean }) {
  const lines: string[] = []
  if (key) lines.push(profile.fish ? `set -gx SILK_API_KEY "${key}"` : `export SILK_API_KEY="${key}"`)
  if (claude) lines.push(claudeLine(profile))
  const text = readText(profile.file) ?? ''
  const without = removeBlock(text)
  if (!lines.length) return without !== text && removeFromProfile(profile)
  const block = [start, ...lines, end].join('\n')
  const separator = without === '' || without.endsWith('\n\n') ? '' : without.endsWith('\n') ? '\n' : '\n\n'
  return writeText(profile.file, without + separator + block + '\n')
}

/**
 * claude-silk: Claude Code on its own folder, with the variables Claude Code
 * reads before its settings unset, since an empty value still counts as set.
 * bash and zsh get a function, so a `claude` the user defined as an alias
 * still runs; `env -u` finds only a `claude` on the PATH.
 */
function claudeLine(profile: Profile) {
  const dir = claudeDir.replace(home, '$HOME')
  const env = `env ${unsetAtStart.map((name) => `-u ${name}`).join(' ')} CLAUDE_CONFIG_DIR="${dir}" claude`
  if (profile.fish) return `function ${claudeCommand}; ${env} $argv; end`
  // sh reads .profile and rejects a hyphen in a function name.
  if (basename(profile.file) === '.profile') return `alias ${claudeCommand}='${env}'`
  return `function ${claudeCommand} { (unset ${unsetAtStart.join(' ')}; CLAUDE_CONFIG_DIR="${dir}" claude "$@") }`
}

export function hasBlock(profile: Profile) {
  return currentBlock(readText(profile.file) ?? '') !== null
}

/** What our block sets now, by name. */
export function blockHolds(profile: Profile) {
  const block = currentBlock(readText(profile.file) ?? '') ?? ''
  return [...(/SILK_API_KEY/.test(block) ? ['SILK_API_KEY'] : []), ...(block.includes(claudeCommand) ? [claudeCommand] : [])]
}

export function removeFromProfile(profile: Profile) {
  const text = readText(profile.file)
  if (text === null || currentBlock(text) === null) return false
  const left = removeBlock(text)
  // A file holding nothing but our block goes, as it came.
  return putBack(profile.file, left, left === '')
}

function currentBlock(text: string) {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from)
  return from === -1 || to === -1 ? null : text.slice(from, to + end.length)
}

function removeBlock(text: string) {
  const block = currentBlock(text)
  if (block === null) return text
  return text.replace(new RegExp(`\\n*${escape(block)}\\n?`), '\n').replace(/^\n/, '')
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Windows has no profile we write to, so a typed key goes in the user's
// environment, the way System Properties saves one: new terminals get it.
// .NET's Environment.SetEnvironmentVariable with the User target writes
// HKEY_CURRENT_USER\Environment and tells running programs with
// WM_SETTINGCHANGE (learn.microsoft.com/dotnet/api/system.environment.setenvironmentvariable).
// The key reaches PowerShell in its environment, never its arguments, which
// other programs can read (nodejs.org/api/child_process.html, the env option).

function powershell(command: string, env: NodeJS.ProcessEnv = process.env) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 30_000,
  })
}

/** SILK_API_KEY in the Windows user environment, which terminals opened before it was set don't have. */
export function windowsKey() {
  if (process.platform !== 'win32') return null
  try {
    return powershell("[Environment]::GetEnvironmentVariable('SILK_API_KEY', 'User')").trim() || null
  } catch {
    return null
  }
}

export function saveWindowsKey(key: string) {
  try {
    powershell("[Environment]::SetEnvironmentVariable('SILK_API_KEY', $env:SILK_API_KEY, 'User')", {
      ...process.env,
      SILK_API_KEY: key,
    })
    return true
  } catch {
    return false
  }
}

/** Deletes it: a null value deletes the variable, and [NullString] keeps PowerShell from passing "" instead. */
export function removeWindowsKey() {
  try {
    powershell("[Environment]::SetEnvironmentVariable('SILK_API_KEY', [NullString]::Value, 'User')")
    return true
  } catch {
    return false
  }
}
