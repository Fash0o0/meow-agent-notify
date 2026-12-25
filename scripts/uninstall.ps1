[CmdletBinding()]
param(
  [switch]$NoPath
)

$ErrorActionPreference = "Stop"
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

$UserHome = $env:USERPROFILE
if ([string]::IsNullOrWhiteSpace($UserHome)) { $UserHome = $HOME }
$InstallDir = Join-Path $UserHome ".meow"
$UninstallJs = Join-Path $InstallDir "uninstall.mjs"

Write-Host "MeoW Agent Notify 卸载器"
Write-Host "----------------------------------------"

if (-not (Test-Path -LiteralPath $UninstallJs -PathType Leaf)) {
  Write-Host ("[错误] 未找到 " + $UninstallJs + "，MeoW 可能尚未安装。") -ForegroundColor Red
  exit 1
}

$nodeCmd = Get-Command -Name "node" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $nodeCmd) {
  Write-Host "[错误] 未检测到可用的 Node.js，无法运行卸载脚本。" -ForegroundColor Red
  Write-Host "请安装 Node.js 20+ 后重试：https://nodejs.org/en/download"
  exit 1
}

& $nodeCmd.Source $UninstallJs
if ($LASTEXITCODE -ne 0) {
  Write-Host ("[错误] 卸载脚本返回 " + $LASTEXITCODE + "。") -ForegroundColor Red
  exit $LASTEXITCODE
}

if (-not $NoPath) {
  $binDir = Join-Path $UserHome ".local\bin"
  $remaining = @()
  if (Test-Path -LiteralPath $binDir -PathType Container) {
    $remaining = @(Get-ChildItem -LiteralPath $binDir -Force -ErrorAction SilentlyContinue)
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
    if (Test-Path -LiteralPath $binDir -PathType Container) {
      try { Remove-Item -LiteralPath $binDir -Force -ErrorAction Stop } catch {}
    }
  } else {
    Write-Host ("保留 PATH 与目录（目录中还有其他文件）：" + $binDir)
  }
}

Write-Host ""
Write-Host "卸载完成。正式配置、日志和备份仍保留在：" -ForegroundColor Green
Write-Host ("  " + $InstallDir)
Write-Host "如不再需要，可手动删除该目录。"
exit 0
