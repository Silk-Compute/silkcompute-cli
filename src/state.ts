import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { exists, home, madeDirs, madeFiles, makeDir, readText, removeFile, writeText } from './files.js'

// What the last run chose, so update can keep it and list can show it. Never
// the key.

export interface State {
  /** The standard models are added too. */
  standard?: boolean
  /** The model agents start on, when the user chose one. */
  model?: string
  /** The model ids set up last time. */
  models?: string[]
  /** The file each agent's setup wrote, by agent id. */
  files?: Record<string, string>
  /** We saved the key in the Windows user environment, so remove takes it out. */
  windowsKey?: boolean
  /** The folders our runs made, so remove takes out only those. */
  dirs?: string[]
  /** The files our runs created, so remove deletes only those. */
  madeFiles?: string[]
}

export function stateFile() {
  const dir =
    process.platform === 'win32'
      ? (process.env.APPDATA ?? join(home, 'AppData', 'Roaming'))
      : process.env.XDG_CONFIG_HOME || join(home, '.config')
  return join(dir, 'silkcompute', 'state.json')
}

export function readState(): State {
  try {
    const state = JSON.parse(readText(stateFile()) ?? '{}')
    if (!state || typeof state !== 'object' || Array.isArray(state)) return {}
    for (const dir of Array.isArray(state.dirs) ? state.dirs : []) if (typeof dir === 'string') madeDirs.add(dir)
    for (const file of Array.isArray(state.madeFiles) ? state.madeFiles : []) if (typeof file === 'string') madeFiles.add(file)
    return state
  } catch {
    return {}
  }
}

export function writeState(state: State) {
  // Its own folder first, so the list holds it too.
  makeDir(dirname(stateFile()))
  const dirs = [...madeDirs].filter((dir) => existsSync(dir)).sort()
  const files = [...madeFiles].filter((file) => file !== stateFile() && exists(file)).sort()
  writeText(stateFile(), JSON.stringify({ ...state, dirs, madeFiles: files }, null, 2) + '\n')
}

export function deleteState() {
  return removeFile(stateFile())
}
