# 本机构建与打包脚本：把 Rust（GNU 工具链）与项目内 MinGW 工具链加入 PATH 后执行 Tauri 构建
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts\build.ps1                 # 按当前版本构建并打包便携版
#   powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Bump patch    # 升级版本号（major/minor/patch）后构建打包
#   powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Version 0.2.0 # 指定版本号后构建打包
#   powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -NoPackage     # 只构建 release exe，不打包
#   powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -DebugBuild    # 只构建 debug exe（不打包）
param(
  [switch]$DebugBuild,
  [switch]$NoPackage,
  [ValidateSet('major', 'minor', 'patch')]
  [string]$Bump,
  [string]$Version
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$mingwBin = Join-Path $projectRoot '.toolchain\mingw64\mingw64\bin'
if (-not (Test-Path (Join-Path $mingwBin 'gcc.exe'))) {
  throw "未找到本地 MinGW 工具链（$mingwBin），请先安装 MinGW-w64（binutils + gcc + crt + headers + gmp/mpfr/mpc/isl/zlib/zstd）到该目录。"
}
$env:PATH = "$cargoBin;$mingwBin;$env:PATH"

function Write-Utf8NoBom([string]$path, [string]$text) {
  [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-PackageVersion {
  $pkgPath = Join-Path $projectRoot 'package.json'
  $pkg = [System.IO.File]::ReadAllText($pkgPath) | ConvertFrom-Json
  return [string]$pkg.version
}

function Get-NextVersion([string]$base, [string]$bump) {
  $parts = $base.Split('.')
  if ($parts.Length -lt 3) { throw "当前版本号格式不正确：$base" }
  $major = [int]$parts[0]
  $minor = [int]$parts[1]
  $patch = [int]$parts[2]
  if ($bump -eq 'major') { $major++; $minor = 0; $patch = 0 }
  elseif ($bump -eq 'minor') { $minor++; $patch = 0 }
  elseif ($bump -eq 'patch') { $patch++ }
  return "$major.$minor.$patch"
}

function Set-ProjectVersion([string]$newVersion) {
  $jsonPattern = '("version"\s*:\s*")[^"]+(")'
  $pkgPath = Join-Path $projectRoot 'package.json'
  $pkgText = ([regex]$jsonPattern).Replace([System.IO.File]::ReadAllText($pkgPath), '${1}' + $newVersion + '${2}', 1)
  Write-Utf8NoBom $pkgPath $pkgText

  $confPath = Join-Path $projectRoot 'src-tauri\tauri.conf.json'
  $confText = ([regex]$jsonPattern).Replace([System.IO.File]::ReadAllText($confPath), '${1}' + $newVersion + '${2}', 1)
  Write-Utf8NoBom $confPath $confText

  $cargoPath = Join-Path $projectRoot 'src-tauri\Cargo.toml'
  $cargoPattern = '(?m)^(version\s*=\s*")[^"]+(")'
  $cargoText = ([regex]$cargoPattern).Replace([System.IO.File]::ReadAllText($cargoPath), '${1}' + $newVersion + '${2}', 1)
  Write-Utf8NoBom $cargoPath $cargoText
  Write-Host "版本号已更新为 $newVersion（package.json / tauri.conf.json / Cargo.toml）"
}

Push-Location $projectRoot
try {
  # 前端由脚本先构建，这里通过临时配置文件跳过 tauri 的 beforeBuildCommand
  # （PowerShell 5 直接把含双引号的 JSON 传给原生命令行会丢失引号，所以走文件）
  $cfgFile = Join-Path $env:TEMP 'minmap-build-config.json'
  Write-Utf8NoBom $cfgFile '{"build":{"beforeBuildCommand":""}}'

  if ($DebugBuild) {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
    & npx.cmd tauri build --debug --no-bundle --config $cfgFile
    if ($LASTEXITCODE -ne 0) { throw 'Tauri 构建失败' }
    Write-Host "构建完成：$projectRoot\src-tauri\target\debug\minmap.exe"
    return
  }

  $current = Get-PackageVersion
  $target = $current
  if ($Version) {
    if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "版本号格式应为 x.y.z：$Version" }
    $target = $Version
  } elseif ($Bump) {
    $target = Get-NextVersion $current $Bump
  }
  if ($target -ne $current) { Set-ProjectVersion $target }

  & npm.cmd run build
  if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
  # 前端已构建，跳过 tauri 的 beforeBuildCommand（子进程环境里 npm 可能不在 PATH）
  & npx.cmd tauri build --no-bundle --config $cfgFile
  if ($LASTEXITCODE -ne 0) { throw 'Tauri 构建失败' }

  $exe = Join-Path $projectRoot 'src-tauri\target\release\minmap.exe'
  $dll = Join-Path $projectRoot 'src-tauri\target\release\WebView2Loader.dll'
  if (-not (Test-Path -LiteralPath $exe)) { throw "未找到构建产物：$exe" }
  if (-not (Test-Path -LiteralPath $dll)) { throw "未找到构建产物：$dll" }

  if ($NoPackage) {
    Write-Host "构建完成：$exe（版本 $target，已跳过打包）"
    return
  }

  $releaseDir = Join-Path $projectRoot 'release'
  New-Item -ItemType Directory -Force $releaseDir | Out-Null
  # 目录与压缩包使用固定文件名（版本号由 GitHub Release tag 与程序内部版本体现），
  # 这样解压目录不会因版本升级而过期，在线更新也不需要重命名文件夹
  $dirName = 'Minmap-win-x64'
  $outDir = Join-Path $releaseDir $dirName
  if (Test-Path -LiteralPath $outDir) {
    try {
      Remove-Item -LiteralPath $outDir -Recurse -Force -ErrorAction Stop
    } catch {
      # 旧目录里的 exe 正在运行导致占用时，自动改用 -new 目录输出，不打断当前使用
      $outDir = Join-Path $releaseDir "$dirName-new"
      Write-Warning "旧目录被占用（可能 Minmap 正在运行），改为输出到：$outDir"
      if (Test-Path -LiteralPath $outDir) { Remove-Item -LiteralPath $outDir -Recurse -Force }
    }
  }
  New-Item -ItemType Directory -Force $outDir | Out-Null
  Copy-Item -LiteralPath $exe -Destination (Join-Path $outDir 'Minmap.exe') -Force
  Copy-Item -LiteralPath $dll -Destination (Join-Path $outDir 'WebView2Loader.dll') -Force

  $zipPath = Join-Path $releaseDir "$dirName-portable.zip"
  if (Test-Path -LiteralPath $zipPath) {
    try {
      Remove-Item -LiteralPath $zipPath -Force -ErrorAction Stop
    } catch {
      throw "无法覆盖压缩包（$zipPath），请先关闭占用它的程序后重试。"
    }
  }
  Compress-Archive -Path (Join-Path $outDir '*') -DestinationPath $zipPath -Force

  # 生成 SHA256 校验文件，在线更新时客户端会下载同名的 .sha256 文件做完整性校验
  $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLower()
  $shaPath = "$zipPath.sha256"
  $shaText = "$hash  $(Split-Path -Leaf $zipPath)`n"
  [System.IO.File]::WriteAllText($shaPath, $shaText, (New-Object System.Text.UTF8Encoding($false)))

  Write-Host ''
  Write-Host "打包完成（版本 $target）"
  Write-Host "  解压目录：$outDir"
  Write-Host "  便携压缩包：$zipPath"
  Write-Host "  SHA256 文件：$shaPath"
  Write-Host "  SHA256：$hash"
  Write-Host "  发布提醒：GitHub Release 需要同时上传 .zip 和 .zip.sha256 两个文件，在线更新才能通过校验"
  Write-Host "  建议提交版本：git add -A; git commit -m `"chore: release v$target`"; git tag v$target"
} finally {
  Pop-Location
}
