import { claudeCode } from './claude-code.js'
import { cline } from './cline.js'
import { codebuddy } from './codebuddy.js'
import { codex } from './codex.js'
import { commandCode } from './command-code.js'
import { crush } from './crush.js'
import { deepseekHarness } from './deepseek-harness.js'
import { droid } from './droid.js'
import { fx } from './fx.js'
import { githubCopilot } from './github-copilot.js'
import { goose } from './goose.js'
import { gptme } from './gptme.js'
import { grok } from './grok.js'
import { hermes } from './hermes.js'
import { junie } from './junie.js'
import { kilo } from './kilo.js'
import { kimiCodeCli } from './kimi-code-cli.js'
import { llm } from './llm.js'
import { minimaxCode } from './minimax-code.js'
import { mistralVibe } from './mistral-vibe.js'
import { mux } from './mux.js'
import { nanocoder } from './nanocoder.js'
import { ohMyPi } from './oh-my-pi.js'
import { openclaw } from './openclaw.js'
import { opencode } from './opencode.js'
import { openhands } from './openhands.js'
import { pi } from './pi.js'
import { qwenCode } from './qwen-code.js'
import { zed } from './zed.js'
import type { Agent } from './types.js'

export type { Agent, Setup } from './types.js'
export { claudeCode }

/** Every agent we set up, most used first, in the order the picker lists them. */
export const agents: Agent[] = [
  claudeCode,
  codex,
  opencode,
  pi,
  githubCopilot,
  hermes,
  ohMyPi,
  deepseekHarness,
  openclaw,
  zed,
  kimiCodeCli,
  qwenCode,
  cline,
  kilo,
  codebuddy,
  grok,
  mistralVibe,
  commandCode,
  minimaxCode,
  droid,
  openhands,
  goose,
  crush,
  llm,
  junie,
  gptme,
  nanocoder,
  mux,
  fx,
]
