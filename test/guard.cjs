// Loaded with --require into every CLI run of the round trip: the home folder
// must be inside the case's own folder, and any write outside it throws
// before it happens.
const fs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const { homedir } = require('node:os')
const { resolve, sep } = require('node:path')
const { fileURLToPath } = require('node:url')

function currentRoot() {
  const root = process.env.SILKCOMPUTE_TEST_ROOT
  if (!root) throw new Error('SILKCOMPUTE_TEST_ROOT is not set')
  return root
}

function check(target, name) {
  if (typeof target === 'number') return // a file descriptor, opened through a checked call
  const root = currentRoot()
  // Windows long paths, as rmSync passes them on: \\?\C:\... and \\?\UNC\server\...
  const path = resolve(target instanceof URL ? fileURLToPath(target) : String(target)).replace(
    /^\\\\\?\\(UNC\\)?/,
    (_, unc) => (unc ? '\\\\' : ''),
  )
  if (path !== root && !path.startsWith(root + sep)) throw new Error(`${name} outside the test folder: ${path}`)
}
check(homedir(), 'home')

const writes = ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'chmod', 'chown', 'truncate', 'utimes', 'symlink', 'link']
const moves = ['rename', 'copyFile', 'cp']
const writing = (flags) => flags !== undefined && flags !== 'r' && flags !== 'rs' && flags !== fs.constants.O_RDONLY

function wrap(target, name, paths) {
  const original = target[name]
  if (typeof original !== 'function') return
  target[name] = function (...args) {
    for (const index of paths(args)) check(args[index], name)
    return original.apply(this, args)
  }
}
for (const api of [fs, fs.promises]) {
  for (const name of writes) for (const suffix of api === fs ? ['', 'Sync'] : ['']) wrap(api, name + suffix, () => [0])
  for (const name of moves) for (const suffix of api === fs ? ['', 'Sync'] : ['']) wrap(api, name + suffix, () => [0, 1])
  for (const name of api === fs ? ['open', 'openSync', 'createWriteStream'] : ['open']) {
    wrap(api, name, (args) => (name === 'createWriteStream' || writing(args[1]) ? [0] : []))
  }
}

// Nor may a run read or change the Windows user environment, where the CLI
// would save a typed key: PowerShell, setx and reg stay out of reach.
const childProcess = require('node:child_process')
for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync']) {
  wrap(childProcess, name, (args) => {
    if (/(^|[\\/\s])(powershell|pwsh|setx|reg)(\.exe)?(\s|$)/i.test(String(args[0]))) {
      throw new Error(`${args[0]} is off limits in the test`)
    }
    return []
  })
}
syncBuiltinESMExports()
