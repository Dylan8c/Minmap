$ErrorActionPreference = 'Stop'
$pidToWait = __PID__
$srcExe = '__SRC_EXE__'
$srcDll = '__SRC_DLL__'
$dstExe = '__DST_EXE__'
$dstDll = '__DST_DLL__'
$dstDir = '__DST_DIR__'
$zip = '__ZIP__'
$script = '__SCRIPT__'
$workDir = '__WORK_DIR__'
$tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
# 把脚本自身的工作目录切到临时目录，避免占用待重命名的程序目录导致 Rename-Item 失败
Set-Location -LiteralPath $tempRoot
$workFull = ''
if ($workDir) {
  $candidate = [System.IO.Path]::GetFullPath($workDir)
  $leaf = Split-Path -Leaf $candidate
  $parent = Split-Path -Parent $candidate
  if ($leaf -like 'minmap-update-*' -and $parent -and ($parent.TrimEnd('\') + '\') -ieq $tempRoot) {
    $workFull = $candidate
  }
}
# 备份只放在本次更新的临时目录内，避免与其他文件同名
$bak = if ($workFull) { Join-Path $workFull 'old-exe.bak' } else { Join-Path $tempRoot 'minmap-old-exe.bak' }

try {
  $p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue
  if ($p) {
    $p.WaitForExit(20000) | Out-Null
  }
  Start-Sleep -Milliseconds 500
  # 兼容旧版带版本号的解压目录（Minmap-x.y.z-win-x64）：旧进程退出后统一改为固定目录名，避免目录名版本过期
  try {
    $dirItem = Get-Item -LiteralPath $dstDir -ErrorAction Stop
    if ($dirItem.Name -ne 'Minmap-win-x64' -and $dirItem.Name -match '^Minmap-(?:\d+\.\d+\.\d+-)?win-x64(?:-portable)?$' -and $dirItem.Parent) {
      $targetName = 'Minmap-win-x64'
      $parentPath = $dirItem.Parent.FullName
      $targetDir = Join-Path $parentPath $targetName
      if (-not (Test-Path -LiteralPath $targetDir)) {
        for ($i = 0; $i -lt 10; $i++) {
          try {
            Rename-Item -LiteralPath $dstDir -NewName $targetName -ErrorAction Stop
            $dstDir = $targetDir
            $dstExe = Join-Path $dstDir (Split-Path -Leaf $dstExe)
            $dstDll = Join-Path $dstDir 'WebView2Loader.dll'
            break
          } catch {
            Start-Sleep -Milliseconds 300
          }
        }
      }
    }
  } catch {}
  if (Test-Path -LiteralPath $dstExe) {
    Copy-Item -LiteralPath $dstExe -Destination $bak -Force
  }
  Copy-Item -LiteralPath $srcExe -Destination $dstExe -Force
  if ($srcDll -and (Test-Path -LiteralPath $srcDll)) {
    Copy-Item -LiteralPath $srcDll -Destination $dstDll -Force
  }
  Start-Process -FilePath $dstExe -WorkingDirectory $dstDir
} catch {
  try {
    if (Test-Path -LiteralPath $bak) {
      Copy-Item -LiteralPath $bak -Destination $dstExe -Force
    }
  } catch {}
  try {
    Start-Process -FilePath $dstExe -WorkingDirectory $dstDir
  } catch {}
}

Start-Sleep -Seconds 2
try {
  # 安全限制：只清理系统临时目录下、名字符合 minmap-update-* 的本次更新临时目录（zip、脚本、备份都在其中）
  if ($workFull -and (Test-Path -LiteralPath $workFull)) {
    Remove-Item -LiteralPath $workFull -Recurse -Force -ErrorAction SilentlyContinue
  } elseif (-not $workFull) {
    Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue
  }
} catch {}
