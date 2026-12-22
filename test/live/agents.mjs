// How each agent runs one task without a person: its command, with {task}
// for the prompt and {model} for our model id, run by bash, or by PowerShell
// on Windows (`windows` when that differs). Flags are each tool's own for
// approving its edits and commands. Agents without a command here are
// editors or extensions, checked by the round trip alone. `logs`, a folder
// under home: when the task fails, the end of its newest file goes in the log.

/** No update checks or telemetry in the middle of a run. */
export const quiet = {
  DISABLE_AUTOUPDATER: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  KILO_TELEMETRY_LEVEL: 'off',
  CRUSH_DISABLE_METRICS: '1',
  GROK_DISABLE_AUTOUPDATER: '1',
  NANOCODER_NO_UPDATE_CHECK: '1',
  FX_AUTO_UPGRADE: '0',
  COMMANDCODE_SKIP_UPDATES: '1',
}

export const specs = {
  'claude-code': {
    // claude-silk is a shell function in the profile off Windows, a command on Windows.
    command: 'claude-silk -p {task} --dangerously-skip-permissions --max-turns 12 --output-format json',
    profile: true,
  },
  codex: { command: 'codex --profile silk exec --skip-git-repo-check --sandbox danger-full-access {task}' },
  // A private server, so it has the key, as OpenCode 2's docs run it in CI.
  opencode: { command: 'opencode run --standalone --auto --format json -m silkcompute/{model} {task}' },
  'github-copilot': { command: 'copilot --model silkcompute/{model} --allow-all-tools --no-auto-update -p {task}' },
  // It runs unattended only in a folder the user trusted, or with this set.
  cline: { command: 'cline -y {task}', env: { CLINE_TRUST_WORKSPACE: '1' } },
  kilo: { command: 'kilo run --auto --model silkcompute/{model} {task}' },
  goose: { command: 'goose run -t {task}' },
  crush: { command: 'crush run -y -q -m silkcompute/{model} {task}' },
  'qwen-code': { command: 'qwen --yolo -o json {task}' },
  droid: { command: 'droid exec --auto high -o json {task}' },
  'kimi-code-cli': { command: 'kimi -p {task}' },
  grok: {
    command:
      'grok -p {task} --always-approve --output-format json --no-subagents --disable-web-search --no-memory --no-auto-update',
  },
  junie: {
    command: 'junie --skip-update-check --model custom:silkcompute-{model} {task}',
    // Windows' NUL as stdin reads as a console, and Junie's console calls on
    // it fail with "Incorrect function": an empty pipe instead.
    windowsStdin: 'pipe',
    logs: '.junie/logs',
  },
  codebuddy: { command: 'codebuddy -p {task} -y --model {model} --output-format stream-json' },
  pi: { command: 'pi --model silkcompute/{model} -p {task}' },
  'oh-my-pi': { command: 'omp --model silkcompute/{model} -p {task}' },
  'mistral-vibe': { command: 'vibe -p {task} --trust --auto-approve --output text' },
  openhands: { command: 'openhands --headless -t {task}' },
  openclaw: { command: 'openclaw agent exec --json --model silkcompute/{model} {task}' },
  gptme: { command: 'gptme -n -y {task}' },
  llm: {
    // LLM has no tools of its own; these three let it read, write and run hello.py.
    command: 'llm -m silkcompute/{model} --functions tools.py --td --cl 10 {task}',
    files: {
      'tools.py': [
        'import subprocess, sys',
        '',
        'def read_file(path: str) -> str:',
        '    "Returns the text of a file."',
        '    return open(path, encoding="utf-8").read()',
        '',
        'def write_file(path: str, text: str) -> str:',
        '    "Replaces a file\'s text."',
        '    open(path, "w", encoding="utf-8").write(text)',
        '    return "written"',
        '',
        'def run_python(path: str) -> str:',
        '    "Runs a Python file and returns what it prints."',
        '    done = subprocess.run([sys.executable, path], capture_output=True, text=True)',
        '    return done.stdout + done.stderr',
        '',
      ].join('\n'),
    },
  },
  'minimax-code': { command: 'mcode exec {task} --permission full --output-format stream-json' },
  nanocoder: { command: 'nanocoder --trust-directory --mode yolo run {task}' },
  mux: { command: 'xum run --json -m silkcompute:{model} {task}' },
  fx: { command: 'fx ask --full-access --stream-events {task}' },
  // It asks for a sign-in to its own service first; these variables are how
  // its docs run it without one, against a provider of your own.
  'command-code': {
    command: 'cmd -p {task} --yolo --skip-onboarding --trust',
    windows: 'cmdc -p {task} --yolo --skip-onboarding --trust',
    env: { CMD_LOCAL_ONLY: '1', COMMAND_CODE_API_KEY: 'placeholder-not-a-key' },
  },
  hermes: { command: 'hermes chat -q {task} --oneshot -Q --yolo --max-turns 12' },
  zed: {},
}
