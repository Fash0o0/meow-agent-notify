[CmdletBinding()]
param(
  [switch]$NoPath
)

$ErrorActionPreference = "Stop"
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

# Use this package's menu even for v1.0.0 installations.
$PayloadDir = Join-Path $PSScriptRoot "payload"
if (-not (Test-Path -LiteralPath $PayloadDir -PathType Container)) {
  $PayloadDir = Join-Path (Split-Path -Parent $PSScriptRoot) "payload"
}
$UninstallJs = Join-Path $PayloadDir "meow\uninstall.mjs"
$UserHome = $env:USERPROFILE
if ([string]::IsNullOrWhiteSpace($UserHome)) { $UserHome = $HOME }

Write-Host "MeoW Agent Notify 卸载器"
Write-Host "----------------------------------------"

if (-not (Test-Path -LiteralPath $UninstallJs -PathType Leaf)) {
  Write-Host ("[错误] 未找到 " + $UninstallJs + "，请完整解压安装包。") -ForegroundColor Red
  exit 1
}

$nodeCmd = Get-Command -Name "node" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $nodeCmd) {
  Write-Host "[错误] 未检测到可用的 Node.js，无法运行卸载脚本。" -ForegroundColor Red
  Write-Host "请安装 Node.js 20+ 后重试：https://nodejs.org/en/download"
  exit 1
}

& $nodeCmd.Source $UninstallJs --from-installer
# A cancelled menu must leave the user PATH untouched.
if ($LASTEXITCODE -eq 2) { exit 0 }
if ($LASTEXITCODE -ne 0) {
  Write-Host ("[错误] 卸载脚本返回 " + $LASTEXITCODE + "。") -ForegroundColor Red
  exit $LASTEXITCODE
}

if (-not $NoPath) {
  $binDir = Join-Path $UserHome ".local\bin"
  $remaining = @()
  if (Test-Path -LiteralPath $binDir -PathType Container) {
    $remaining = @(Get-ChildItem -LiteralPath $binDir -Force -ErrorAction Stop)
  }
  if ($remaining.Count -eq 0) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if (-not [string]::IsNullOrWhiteSpace($userPath)) {
      $normalized = $binDir.TrimEnd('\')
      $kept = @()
      $removed = $false
      foreach ($part in @($userPath -split ';')) {
        if ([string]::IsNullOrWhiteSpace($part)) { continue }
        if ($part.Trim().TrimEnd('\') -eq $normalized) {
          $removed = $true
        } else {
          $kept += $part.Trim()
        }
      }
      if ($removed) {
        [Environment]::SetEnvironmentVariable("Path", ($kept -join ';'), "User")
        Write-Host ("已从用户 PATH 移除：" + $binDir + "（请重开终端）")
      }
    }
  } else {
    Write-Host ("保留 PATH 与目录（目录中还有其他文件）：" + $binDir)
  }
}

exit 0
