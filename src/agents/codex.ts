import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { home, onPath, removeFile, writeText } from '../files.js'
import { apiUrl } from '../models.js'
import { provider } from './shared.js'
import type { Agent } from './types.js'

const codexHome = () => process.env.CODEX_HOME ?? join(home, '.codex')

// A profile file layered over the user's config.toml by `codex --profile
// silk`, so OpenAI stays their default. Codex reads the models from the API.
export const codex: Agent = {
  id: 'codex',
  name: 'Codex',
  installed: () => onPath('codex') || existsSync(codexHome()),
  configured: () => existsSync(join(codexHome(), 'silk.config.toml')),
  add({ primary }) {
    const file = join(codexHome(), 'silk.config.toml')
    writeText(
      file,
      `# Written by npx silkcompute. Start Codex with: codex --profile silk
model = "${primary.id}"
model_provider = "${provider}"
web_search = "disabled"

[model_providers.${provider}]
name = "Silk Compute"
base_url = "${apiUrl}"
env_key = "SILK_API_KEY"
model_catalog_url = "${apiUrl}/codex/models"
`,
    )
    return { file, start: 'codex --profile silk' }
  },
  remove: () => removeFile(join(codexHome(), 'silk.config.toml')),
}
