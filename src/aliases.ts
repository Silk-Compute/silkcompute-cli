/**
 * Other names an agent or a tool set up by hand answers to: its command, its
 * brand, and skills.sh's id where that differs from ours. A new one's go here too.
 */
export const aliases: Record<string, string> = {
  claude: 'claude-code',
  copilot: 'github-copilot',
  kilocode: 'kilo',
  'kilo-code': 'kilo',
  qwen: 'qwen-code',
  factory: 'droid',
  kimi: 'kimi-code-cli',
  'kimi-cli': 'kimi-code-cli',
  vibe: 'mistral-vibe',
  'hermes-agent': 'hermes',
  vscode: 'github-copilot',
  'grok-build': 'grok',
  xum: 'mux',
  minimax: 'minimax-code',
  mcode: 'minimax-code',
  commandcode: 'command-code',
  dsh: 'deepseek-harness',
  omp: 'oh-my-pi',
  ohmypi: 'oh-my-pi',
  deepseek: 'deepseek-harness',
  // Set up by hand, in src/guides.ts.
  'warp-terminal': 'warp',
  ampcode: 'amp',
  'jetbrains-ai': 'jetbrains',
  'ai-assistant': 'jetbrains',
  intellij: 'jetbrains',
  pycharm: 'jetbrains',
  webstorm: 'jetbrains',
  goland: 'jetbrains',
  phpstorm: 'jetbrains',
  rubymine: 'jetbrains',
  clion: 'jetbrains',
  rider: 'jetbrains',
  rustrover: 'jetbrains',
  'trae-cn': 'trae',
  'qoder-cn': 'qoder',
  qodercli: 'qoder',
  qodercn: 'qoder',
  'z-code': 'zcode',
  aiderdesk: 'aider-desk',
  letta: 'letta-code',
  forge: 'forgecode',
}

/** The agents, or tools set up by hand, for names typed by the user, and the names that match none. */
export function resolveAgents<T extends { id: string }>(names: string[], agents: T[]) {
  const found = new Set<T>()
  const unknown: string[] = []
  for (const name of names) {
    const id = name.trim().toLowerCase().replace(/[\s_]+/g, '-')
    const agent = agents.find((item) => item.id === id) ?? agents.find((item) => item.id === aliases[id])
    if (agent) found.add(agent)
    else unknown.push(name)
  }
  return { chosen: agents.filter((agent) => found.has(agent)), unknown }
}
