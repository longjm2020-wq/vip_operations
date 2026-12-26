param(
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverPath = Join-Path $scriptDir "server.mjs"
if (-not (Test-Path $serverPath)) {
  throw "找不到伴侣服务端入口：$serverPath"
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCmd) { $nodeCmd.Source } else { "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $nodePath)) {
  throw "未检测到 Node.js 可执行文件：$nodePath"
}

$runtimeDir = Join-Path $env:LOCALAPPDATA "XutiSkydiveCompanion"
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null

$logPath = Join-Path $runtimeDir "skydive-companion.log"
$pidFile = Join-Path $runtimeDir "pid.txt"
$startCmdPath = Join-Path $runtimeDir "start-companion.cmd"
$startVbsPath = Join-Path $runtimeDir "start-hidden.vbs"
$stopPs1Path = Join-Path $runtimeDir "stop-companion.ps1"
$startupDir = [Environment]::GetFolderPath("Startup")
$startupVbsPath = Join-Path $startupDir "XutiSkydiveCompanion.vbs"

# 生成 UTF-8 启动批处理（使用 chcp 65001 兼容含中文路径）
$cmdContent = @"
@echo off
chcp 65001 >nul
"$nodePath" "$serverPath" >> "$logPath" 2>&1
"@
[System.IO.File]::WriteAllText($startCmdPath, $cmdContent, [System.Text.UTF8Encoding]::new($false))

# 生成无黑框静默启动 VBS（ANSI 编码兼容 WSH，路径已由 cmd 文件承载）
$vbsContent = @"
Set shell = CreateObject("WScript.Shell")
shell.Run """$startCmdPath""", 0, False
"@
[System.IO.File]::WriteAllText($startVbsPath, $vbsContent, [System.Text.Encoding]::Default)

# 写入当前用户 Windows 登录自启目录
[System.IO.File]::WriteAllText($startupVbsPath, $vbsContent, [System.Text.Encoding]::Default)

# 生成一键停止脚本
$stopContent = @'
$ErrorActionPreference = "SilentlyContinue"
$runtimeDir = Join-Path $env:LOCALAPPDATA "XutiSkydiveCompanion"
$pidFile = Join-Path $runtimeDir "pid.txt"
if (Test-Path $pidFile) {
  $rawPid = (Get-Content $pidFile -Raw).Trim()
  if ($rawPid -match '^\d+$') {
    Stop-Process -Id ([int]$rawPid) -Force -ErrorAction SilentlyContinue
  }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and $_.CommandLine -match 'skydive-companion[\\/]server\.mjs'
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Host "Skydive 伴侣已停止。"
'@
[System.IO.File]::WriteAllText($stopPs1Path, $stopContent, [System.Text.UTF8Encoding]::new($true))

Write-Host "已生成运行文件：$runtimeDir"
Write-Host "已配置登录自启：$startupVbsPath"
Write-Host "日志文件路径：$logPath"
Write-Host "停止脚本路径：$stopPs1Path"

if ($NoStart) {
  exit 0
}

# 停止旧伴侣实例以确保最新代码生效
& powershell -NoProfile -ExecutionPolicy Bypass -File $stopPs1Path | Out-Null
Start-Sleep -Milliseconds 300

# 通过 Win32_Process.Create 拉起完全脱离当前 Shell 会话树的后台静默进程
$wscriptLine = "wscript.exe `"$startVbsPath`""
$createResult = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $wscriptLine }
if ($createResult.ReturnValue -ne 0) {
  throw "后台启动 Skydive 伴侣失败（Win32_Process.Create 返回码 $($createResult.ReturnValue)）"
}

$health = $null
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:17890/health" -TimeoutSec 2 -ErrorAction Stop
    if ($resp.ok -eq $true -and $resp.service -eq "skydive-companion") {
      $health = $resp
      break
    }
  } catch {
    # 等待服务就绪
  }
}

if (-not $health) {
  Write-Host "=== 启动日志尾部 ==="
  if (Test-Path $logPath) {
    Get-Content $logPath -Tail 20
  }
  throw "Skydive 伴侣未能按时在 http://127.0.0.1:17890/health 就绪。"
}

$runningPid = if (Test-Path $pidFile) { (Get-Content $pidFile -Raw).Trim() } else { "unknown" }
Write-Host "Skydive 伴侣启动成功：v$($health.version) · PID=$runningPid · http://127.0.0.1:17890/health"
