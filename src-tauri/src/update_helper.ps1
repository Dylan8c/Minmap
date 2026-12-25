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
$bak = Join-Path $env:TEMP 'minmap-old-exe.bak'

try {
  $p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue
  if ($p) {
    $p.WaitForExit(20000) | Out-Null
  }
  Start-Sleep -Milliseconds 500
  # 兼容旧版带版本号的解压目录（Minmap-x.y.z-win-x64）：旧进程退出后统一改为固定目录名，避免目录名版本过期
  try {
    $dirItem = Get-Item -LiteralPath $dstDir -ErrorAction Stop
    if ($dirItem.Name -match '^Minmap-\d+\.\d+\.\d+-win-x64$' -and $dirItem.Parent) {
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
  if (Test-Path -LiteralPath $srcExe) {
    Remove-Item -LiteralPath (Split-Path -Parent $srcExe) -Recurse -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $script -Force -ErrorAction SilentlyContinue
  # 安全限制：只允许清理系统临时目录下、名字符合 minmap-update-* 的目录
  $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  if ($workDir) {
    $fullWork = [System.IO.Path]::GetFullPath($workDir)
    $leaf = Split-Path -Leaf $fullWork
    $parent = [System.IO.Path]::GetDirectoryName($fullWork)
    if ($leaf -like 'minmap-update-*' -and $parent -and ($parent.TrimEnd('\') + '\') -ieq $tempRoot -and (Test-Path -LiteralPath $fullWork)) {
      Remove-Item -LiteralPath $fullWork -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
} catch {}
