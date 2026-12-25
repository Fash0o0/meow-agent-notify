[CmdletBinding()]
param(
  [string]$Nickname = "",
  [switch]$NoPrompt,
  [switch]$NoPath
)

$ErrorActionPreference = "Stop"
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

$ScriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($ScriptDir)) {
  $ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$UserHome = $env:USERPROFILE
if ([string]::IsNullOrWhiteSpace($UserHome)) { $UserHome = $HOME }
$InstallDir = Join-Path $UserHome ".meow"
$ConfigPath = Join-Path $InstallDir "config.json"
$script:RuntimeChanged = 0

function Find-Node {
  $cmd = Get-Command -Name "node" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $cmd) { return $null }
  try {
    $raw = & $cmd.Source -p "process.versions.node" 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    $version = ([string]($raw | Select-Object -First 1)).Trim()
    if ($version -notmatch '^\d+\.\d+\.\d+') { return $null }
    return [pscustomobject]@{
      Path = $cmd.Source
      Version = $version
      Major = [int]($version.Split(".")[0])
    }
  } catch {
    return $null
  }
}

function Show-NodeInstallHint {
  Write-Host "[错误] 未检测到可用的 Node.js。" -ForegroundColor Red
  Write-Host "请先安装 Node.js 20 或更高版本，然后重新运行本安装脚本："
  Write-Host "  https://nodejs.org/en/download"
  Write-Host "本安装器不会自动下载或安装 Node.js。"
}

Write-Host "MeoW Agent Notify 安装器"
Write-Host "----------------------------------------"

$node = Find-Node
if ($null -eq $node) {
  Show-NodeInstallHint
  exit 1
}
if ($node.Major -lt 20) {
  Write-Host ("[错误] Node.js 版本过低：v" + $node.Version + "，需要 20 或更高版本。") -ForegroundColor Red
  Write-Host "请升级 Node.js 后重新运行本安装脚本：https://nodejs.org/en/download"
  Write-Host "本安装器不会自动升级或安装 Node.js。"
  exit 1
}
Write-Host ("Node.js: v" + $node.Version + " (" + $node.Path + ")")

$PayloadDir = Join-Path $ScriptDir "payload"
if (-not (Test-Path -LiteralPath $PayloadDir -PathType Container)) {
  $ParentPayload = Join-Path (Split-Path -Parent $ScriptDir) "payload"
  if (Test-Path -LiteralPath $ParentPayload -PathType Container) { $PayloadDir = $ParentPayload }
}
$RuntimeSrc = Join-Path $PayloadDir "meow"
$PluginSrc = Join-Path $PayloadDir "plugins\meow-notify.js"
$RequiredFiles = @(
  (Join-Path $RuntimeSrc "core.mjs"),
  (Join-Path $RuntimeSrc "hook.mjs"),
  (Join-Path $RuntimeSrc "meow.mjs"),
  (Join-Path $RuntimeSrc "install.mjs"),
  (Join-Path $RuntimeSrc "uninstall.mjs"),
  (Join-Path $RuntimeSrc "config.default.json"),
  $PluginSrc
)
foreach ($file in $RequiredFiles) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
    Write-Host ("[错误] 安装包不完整，缺少文件：" + $file) -ForegroundColor Red
    exit 1
  }
}

function Get-ExistingNickname {
  if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { return "" }
  try {
    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -ne $cfg -and $null -ne $cfg.nickname) { return ([string]$cfg.nickname).Trim() }
  } catch {
    Write-Host "[提示] 现有 config.json 无法解析，稍后将由安装程序报告。" -ForegroundColor Yellow
  }
  return ""
}

Write-Host "隐私提示：启用后，任务摘要、工具参数和错误信息可能发送至第三方 MeoW 服务（api.chuckfang.com）。" -ForegroundColor Yellow
Write-Host "请使用自己的接收昵称。若不接受，请关闭窗口退出。"
$Nickname = ([string]$Nickname).Trim()
if ([string]::IsNullOrWhiteSpace($Nickname)) {
  $existingNickname = Get-ExistingNickname
  if (-not [string]::IsNullOrWhiteSpace($existingNickname)) {
    $Nickname = $existingNickname
    Write-Host "将沿用已有 MeoW 昵称。"
  }
}
if ([string]::IsNullOrWhiteSpace($Nickname)) {
  if ($NoPrompt) {
    Write-Host "[错误] 未提供 MeoW 昵称。请使用 -Nickname <昵称>，或去掉 -NoPrompt 后交互输入。" -ForegroundColor Red
    exit 1
  }
  do {
    $entered = Read-Host "请输入你自己的 MeoW 昵称"
    $Nickname = ([string]$entered).Trim()
  } while ([string]::IsNullOrWhiteSpace($Nickname))
}
if ($Nickname -eq "<你的MeoW昵称>") {
  Write-Host "[错误] 请把示例占位符替换为自己的 MeoW 昵称。" -ForegroundColor Red
  exit 1
}
if ($Nickname -match '[\x00-\x1f]') {
  Write-Host "[错误] MeoW 昵称不能包含控制字符。" -ForegroundColor Red
  exit 1
}

function Get-AppCommand([string]$Name) {
  return Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Test-HasCommand([string]$Name) {
  $cmd = Get-AppCommand $Name
  return ($null -ne $cmd)
}

function Test-HasCopilotCli {
  $cmds = @(Get-Command -Name "copilot" -CommandType Application -ErrorAction SilentlyContinue)
  foreach ($item in $cmds) {
    if ([string]$item.Source -notmatch 'copilot-shim') { return $true }
  }
  return $false
}

function Test-CursorInstalled {
  if (Test-HasCommand "cursor") { return $true }
  if (Test-HasCommand "cursor-agent") { return $true }
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\cursor\Cursor.exe"),
    (Join-Path $env:ProgramFiles "Cursor\Cursor.exe"),
    (Join-Path $UserHome ".cursor")
  )
  foreach ($item in $candidates) {
    if (-not [string]::IsNullOrWhiteSpace($item) -and (Test-Path -LiteralPath $item)) { return $true }
  }
  return $false
}

function Detect-Agents {
  $found = New-Object System.Collections.Generic.List[string]
  if ((Test-HasCommand "claude") -or (Test-Path -LiteralPath (Join-Path $UserHome ".claude"))) {
    [void]$found.Add("claude")
  }
  if ((Test-HasCommand "codex") -or (Test-Path -LiteralPath (Join-Path $UserHome ".codex"))) {
    [void]$found.Add("codex")
  }
  if ((Test-HasCommand "gemini") -or (Test-Path -LiteralPath (Join-Path $UserHome ".gemini"))) {
    [void]$found.Add("gemini")
  }
  if ((Test-HasCommand "agy") -or (Test-HasCommand "antigravity") -or (Test-Path -LiteralPath (Join-Path $UserHome ".gemini\config"))) {
    [void]$found.Add("antigravity")
  }
  if (Test-HasCopilotCli) {
    [void]$found.Add("copilot")
  }
  if (Test-CursorInstalled) {
    [void]$found.Add("cursor")
  }
  if ((Test-HasCommand "opencode") -or (Test-Path -LiteralPath (Join-Path $UserHome ".config\opencode"))) {
    [void]$found.Add("opencode")
  }
  return $found.ToArray()
}

$AgentNames = @{
  claude = "Claude Code"
  codex = "Codex CLI"
  gemini = "Gemini CLI"
  antigravity = "Antigravity CLI"
  copilot = "Copilot CLI"
  cursor = "Cursor"
  opencode = "OpenCode"
}
$detected = @(Detect-Agents)
if ($detected.Count -gt 0) {
  $displayDetected = @($detected | ForEach-Object { $AgentNames[$_] })
  Write-Host ("检测到 Agent: " + ($displayDetected -join ", "))
} else {
  Write-Host "未检测到已安装的 Agent CLI；将只安装运行文件、CLI 与 OpenCode 插件。" -ForegroundColor Yellow
}

function Copy-IfChanged([string]$Source, [string]$Destination) {
  $changed = $true
  if (Test-Path -LiteralPath $Destination -PathType Leaf) {
    $sourceHash = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    $destHash = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash
    if ($sourceHash -eq $destHash) { $changed = $false }
  }
  if ($changed) {
    $parent = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $parent)) {
      [void](New-Item -ItemType Directory -Path $parent -Force)
    }
    Copy-Item -LiteralPath $Source -Destination $Destination -Force
    $script:RuntimeChanged++
  }
  return $changed
}

$RuntimeFiles = @("core.mjs", "hook.mjs", "meow.mjs", "install.mjs", "uninstall.mjs", "config.default.json")
foreach ($name in $RuntimeFiles) {
  $null = Copy-IfChanged (Join-Path $RuntimeSrc $name) (Join-Path $InstallDir $name)
}
$ReadmeSrc = Join-Path $ScriptDir "README.md"
if (-not (Test-Path -LiteralPath $ReadmeSrc -PathType Leaf)) {
  $ParentReadme = Join-Path (Split-Path -Parent $ScriptDir) "README.md"
  if (Test-Path -LiteralPath $ParentReadme -PathType Leaf) { $ReadmeSrc = $ParentReadme }
}
if (Test-Path -LiteralPath $ReadmeSrc -PathType Leaf) {
  $null = Copy-IfChanged $ReadmeSrc (Join-Path $InstallDir "README.md")
}
$TemplateDest = Join-Path $InstallDir "opencode-plugin.template.js"
$null = Copy-IfChanged $PluginSrc $TemplateDest
if ($script:RuntimeChanged -gt 0) {
  Write-Host ("运行文件已更新：" + $script:RuntimeChanged + " 个文件")
} else {
  Write-Host "运行文件已是最新版本"
}

$agentsArg = "none"
if ($detected.Count -gt 0) { $agentsArg = $detected -join "," }
$installArgs = @(
  (Join-Path $InstallDir "install.mjs"),
  "--bootstrap",
  "--plugin-template", $TemplateDest,
  "--agents", $agentsArg,
  "--nickname", $Nickname
)
Write-Host ""
Write-Host "写入 hooks、插件与 CLI..."
& $node.Path @installArgs
if ($LASTEXITCODE -ne 0) {
  Write-Host ("[错误] 安装脚本返回 " + $LASTEXITCODE + "，请查看上方错误信息。") -ForegroundColor Red
  exit $LASTEXITCODE
}

function Add-UserPath([string]$DirToAdd) {
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $parts = @()
  if (-not [string]::IsNullOrWhiteSpace($userPath)) {
    $parts = @($userPath -split ';' | Where-Object { $_.Trim() -ne '' })
  }
  $normalized = $DirToAdd.TrimEnd('\')
  foreach ($part in $parts) {
    if ($part.Trim().TrimEnd('\') -eq $normalized) { return $false }
  }
  if ([string]::IsNullOrWhiteSpace($userPath)) {
    $newPath = $DirToAdd
  } else {
    $newPath = $userPath.TrimEnd(';') + ';' + $DirToAdd
  }
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  return $true
}

function Send-EnvironmentChanged {
  try {
    if ($null -eq ("MeowEnvNative" -as [type])) {
      Add-Type -Namespace MeowEnv -Name NativeMethods -MemberDefinition @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@ -ErrorAction Stop
    }
    [UIntPtr]$result = [UIntPtr]::Zero
    [void][MeowEnv.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "Environment", 2, 5000, [ref]$result)
  } catch {}
}

$BinDir = Join-Path $UserHome ".local\bin"
$ShimFile = Join-Path $BinDir "meow.cmd"
if (-not (Test-Path -LiteralPath $ShimFile -PathType Leaf)) {
  Write-Host "[错误] 未生成 meow CLI shim，请检查上方输出。" -ForegroundColor Red
  exit 1
}
$pathStatus = "已跳过（-NoPath）"
if (-not $NoPath) {
  $pathChanged = Add-UserPath $BinDir
  if ($pathChanged) {
    $pathStatus = "已添加到用户 PATH：" + $BinDir + "（请重开终端）"
    Send-EnvironmentChanged
  } else {
    $pathStatus = "已包含：" + $BinDir
  }
  if (($env:Path -split ';') -notcontains $BinDir) {
    $env:Path = $BinDir + ";" + $env:Path
  }
}

Write-Host ""
Write-Host "运行 meow doctor..."
& $node.Path (Join-Path $InstallDir "meow.mjs") doctor
if ($LASTEXITCODE -ne 0) {
  Write-Host "[提示] meow doctor 返回非零状态，请查看上方诊断信息。" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "安装完成。" -ForegroundColor Green
if ($detected.Count -gt 0) {
  Write-Host ("  Agent: " + ($displayDetected -join ", "))
} else {
  Write-Host "  Agent: 未检测到；安装 Agent 后请重新运行本安装脚本。"
}
Write-Host ("  PATH: " + $pathStatus)
Write-Host "  后续:"
Write-Host "    - Codex CLI 首次请在交互界面运行 /hooks，信任新增的 MeoW hooks"
Write-Host "    - Claude Code 若 /hooks 提示配置被外部修改，请进入确认"
Write-Host "    - OpenCode 需要重启或重载插件；已打开的终端请重开后再运行 meow"
Write-Host ("  配置: " + $ConfigPath)
exit 0
