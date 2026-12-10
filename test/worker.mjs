// Persistent worker for test/roundtrip.mjs: keeps V8 warm under --require guard.cjs
// and loads a fresh ESM instance of dist/main.js for each CLI invocation.

import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const cli = join(here, '..', 'dist', 'cli.js')
const mainUrl = pathToFileURL(join(here, '..', 'dist', 'main.js')).href
const baseRoot = process.env.SILKCOMPUTE_TEST_ROOT
const origStdoutWrite = process.stdout.write.bind(process.stdout)
const origStderrWrite = process.stderr.write.bind(process.stderr)
const origExit = process.exit.bind(process)

class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`)
    this.code = code
  }
}

process.on('message', async ({ id, env, cwd, args }) => {
  let out = ''
  let code = 0
  const capture = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') cb = encoding
    out += typeof chunk === 'string' ? chunk : chunk.toString(typeof encoding === 'string' ? encoding : 'utf8')
    if (typeof cb === 'function') cb()
    return true
  }

  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  process.chdir(cwd)
  process.argv = [process.execPath, cli, ...args]
  process.exitCode = 0
  process.stdout.write = capture
  process.stderr.write = capture
  process.exit = (exitCode = 0) => {
    throw new Exit(typeof exitCode === 'number' ? exitCode : 1)
  }

  try {
    await import(`${mainUrl}?r=${id}`)
    code = typeof process.exitCode === 'number' ? process.exitCode : 0
  } catch (error) {
    if (error instanceof Exit) code = error.code
    else {
      code = 1
      out += String(error?.stack ?? error) + '\n'
    }
  } finally {
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
    process.exit = origExit
    process.exitCode = 0
    if (baseRoot) process.env.SILKCOMPUTE_TEST_ROOT = baseRoot
    try {
      process.chdir(here)
    } catch {}
  }

  process.send({ id, code, out: out.replace(/\x1b\[[0-9;]*m/g, '') })
})
