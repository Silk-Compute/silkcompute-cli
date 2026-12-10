# Installs the agents named, or every one with a command-line tool on
# Windows, the way each one's own docs say, one at a time. One that fails to
# install is left out, and said so. The ids that installed go to
# $env:LIVE_OUT\installed.txt.
#
#   ./test/live/install.ps1 -Agents "codex,claude-code"

param([string]$Agents = '')

$ErrorActionPreference = 'Continue'
$out = if ($env:LIVE_OUT) { $env:LIVE_OUT } else { 'live-out' }
New-Item -ItemType Directory -Force $out | Out-Null
$want = @($Agents -split '[,\s]+' | Where-Object { $_ })
$ok = @()
$failed = @()

# Where the installers put their commands.
$dirs = @(
  "$HOME\.local\bin", "$HOME\bin", "$HOME\.kimi-code\bin", "$HOME\.grok\bin",
  "$env:LOCALAPPDATA\hermes\bin"
)
foreach ($dir in $dirs) {
  $env:PATH = "$dir;$env:PATH"
  if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $dir }
}
$env:DISABLE_AUTOUPDATER = '1'
$env:CONFIGURE = 'false'
$env:ADD_TO_PATH = '1'

# Runs one install in its own PowerShell with no input, for ten minutes at
# most, its output in a file of which the log shows the end.
function Install([string]$id, [string]$command, [string]$script) {
  if ($want.Count -and $want -notcontains $id) { return }
  Write-Host "::group::$id"
  Write-Host "> $script"
  $file = Join-Path ([IO.Path]::GetTempPath()) "install-$id.ps1"
  $log = Join-Path $out "install-$id.log"
  Set-Content -Path $file -Value $script -Encoding utf8
  $proc = Start-Process pwsh -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $file `
    -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  if (-not $proc.WaitForExit(600000)) {
    taskkill /T /F /PID $proc.Id | Out-Null
    Write-Host "killed after ten minutes"
  }
  foreach ($part in @($log, "$log.err")) {
    $text = Get-Content -Raw $part -ErrorAction SilentlyContinue
    if ($text) { Write-Host $text.Substring([Math]::Max(0, $text.Length - 3000)) }
  }
  # Installers that add their folder to the user PATH: this job's later steps get it too.
  foreach ($dir in ([Environment]::GetEnvironmentVariable('Path', 'User') -split ';' | Where-Object { $_ })) {
    if (($env:PATH -split ';') -notcontains $dir) {
      $env:PATH = "$dir;$env:PATH"
      if ($env:GITHUB_PATH) { Add-Content -Path $env:GITHUB_PATH -Value $dir }
    }
  }
  $found = Get-Command $command -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) {
    $script:ok += $id
    Write-Host "${id}: $($found.Source)"
  } else {
    $script:failed += $id
    Write-Host "::warning::$id did not install: no $command on PATH"
  }
  Write-Host "::endgroup::"
}

$uv = 'if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { irm https://astral.sh/uv/install.ps1 | iex; $env:PATH = "$HOME\.local\bin;$env:PATH" }'

Install claude-code claude 'irm https://claude.ai/install.ps1 | iex'
Install codex codex 'npm install -g @openai/codex'
Install opencode opencode 'npm install -g @opencode/cli'
Install github-copilot copilot 'npm install -g @github/copilot'
Install cline cline 'npm install -g cline'
Install kilo kilo 'npm install -g @kilocode/cli'
Install goose goose '$env:CONFIGURE = "false"; irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex'
Install crush crush 'npm install -g @charmland/crush'
Install qwen-code qwen 'npm install -g @qwen-code/qwen-code@latest'
Install droid droid 'irm https://app.factory.ai/cli/windows | iex'
Install kimi-code-cli kimi 'irm https://code.kimi.com/kimi-code/install.ps1 | iex'
Install grok grok 'irm https://x.ai/cli/unified/install.ps1 | iex'
Install junie junie "iex (irm 'https://junie.jetbrains.com/install.ps1')"
Install codebuddy codebuddy 'npm install -g @tencent-ai/codebuddy-code'
Install pi pi 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent'
Install oh-my-pi omp 'irm https://omp.sh/install.ps1 | iex'
Install mistral-vibe vibe "$uv; uv tool install mistral-vibe"
Install openclaw openclaw '& ([scriptblock]::Create((iwr -useb https://openclaw.ai/install.ps1))) -NoOnboard'
Install llm llm "$uv; uv tool install llm"
Install minimax-code mcode 'npm install -g @minimax-ai/code'
Install nanocoder nanocoder 'npm install -g @nanocollective/nanocoder'
Install mux xum 'npm install -g @coder/xum'
Install command-code cmdc 'npm install -g command-code@latest'
Install hermes hermes '& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive -SkipBrowser -SkipComputerUse -NoGatewayService'

Set-Content -Path (Join-Path $out 'installed.txt') -Value ($ok -join ',')
Set-Content -Path (Join-Path $out 'install-failed.txt') -Value ($failed -join ',')
Write-Host "installed: $($ok -join ', ')"
Write-Host "failed: $(if ($failed.Count) { $failed -join ', ' } else { 'none' })"
exit 0
