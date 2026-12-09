import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { home, readText, removeFile, writeText } from '../files.js'

// Windows has no shell profile we can write without a script policy change,
// so claude-silk is a command next to the user's own claude, the way npm
// installs one: claude-silk.cmd for PowerShell and cmd, and an extensionless
// sh script for Git Bash. No .ps1, which the default policy would block
// before PowerShell fell back to the .cmd.

const marker = 'Written by npx silkcompute'

/**
 * The folder that holds the user's claude: the native installer's
 * %USERPROFILE%\.local\bin, npm's %APPDATA%\npm, or wherever PATH finds it.
 */
function claudeFolder() {
  try {
    const found = execFileSync('where', ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const first = found.split(/\r?\n/).find((line) => line.trim())
    if (first) return { dir: dirname(first.trim()), onPath: true }
  } catch {}
  return { dir: join(home, '.local', 'bin'), onPath: false }
}

/** Writes claude-silk.cmd and claude-silk; returns their paths and how to start it. */
export function writeCommands(configDir: string, unset: string[]) {
  const { dir, onPath } = claudeFolder()
  const exe = existsSync(join(dir, 'claude.exe'))
  const cmd = !exe && existsSync(join(dir, 'claude.cmd'))
  // %~dp0 is this file's folder: the claude beside it, never one in the
  // current folder, which cmd would otherwise try first.
  const run = exe ? '"%~dp0claude.exe" %*' : cmd ? 'call "%~dp0claude.cmd" %*' : 'call claude %*'
  const batch = [
    '@echo off',
    `rem ${marker}: Claude Code on Silk Compute's models.`,
    'setlocal',
    `set "CLAUDE_CONFIG_DIR=${configDir}"`,
    ...unset.map((name) => `set "${name}="`),
    run,
    '',
  ].join('\r\n')
  // Git Bash finds claude.exe from "claude", and npm's sh script by that name.
  const sibling = exe || cmd ? '"$(dirname "$0")/claude"' : 'claude'
  const script = [
    '#!/bin/sh',
    `# ${marker}: Claude Code on Silk Compute's models.`,
    `unset ${unset.join(' ')}`,
    `CLAUDE_CONFIG_DIR='${configDir.replace(/'/g, `'\\''`)}' exec ${sibling} "$@"`,
    '',
  ].join('\n')
  const files = [join(dir, 'claude-silk.cmd'), join(dir, 'claude-silk')]
  writeText(files[0], batch)
  writeText(files[1], script, 0o755)
  return { files, start: onPath ? 'claude-silk' : files[0] }
}

/**
 * Removes our claude-silk commands from the given paths and the usual
 * folders, and a folder we made for them that this leaves empty.
 */
export function removeCommands(known: string[]) {
  const dirs = [claudeFolder().dir, join(home, '.local', 'bin')]
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
  const candidates = new Set([...known, ...dirs.flatMap((dir) => [join(dir, 'claude-silk.cmd'), join(dir, 'claude-silk')])])
  let removed = false
  for (const file of candidates) {
    if (readText(file)?.includes(marker)) removed = removeFile(file) || removed
  }
  return removed
}
