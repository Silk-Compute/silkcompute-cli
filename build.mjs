import { readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

// One file with every dependency inside, so npx starts it without installing anything else.
// Left readable, so anyone can check what it does to their files and key.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // jsonc-parser's main build is UMD, whose requires esbuild can't follow.
  mainFields: ['module', 'main'],
  define: { VERSION: JSON.stringify(version) },
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
})

// The command itself checks Node first: the bundle's imports fail on older versions before any of it runs.
writeFileSync(
  'dist/cli.js',
  `#!/usr/bin/env node
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 20 || (major === 20 && minor < 12)) {
  console.error('silkcompute needs Node 20.12 or newer. This is Node ' + process.versions.node + '.')
  process.exit(1)
}
import('./main.js')
`,
)
