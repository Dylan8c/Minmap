#!/usr/bin/env bash
# macOS 构建与打包脚本（默认 Apple Silicon / arm64），产物输出到 release/ 固定文件名：
#   release/Minmap-mac-arm64.zip（.app 压缩包）+ .sha256
#   release/Minmap-mac-arm64.dmg + .sha256
# 用法：
#   bash scripts/build-macos.sh
#   MINMAP_MAC_TARGET=x86_64-apple-darwin bash scripts/build-macos.sh
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "此脚本只能在 macOS 上运行（Windows 无法交叉编译 macOS 应用）。" >&2
  exit 1
fi

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"

for cmd in node npm cargo rustup; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "未找到命令：${cmd}，请先安装 Node.js 与 Rust 工具链。" >&2
    exit 1
  fi
done

if ! xcode-select -p >/dev/null 2>&1; then
  echo "未检测到 Xcode Command Line Tools，请先执行：xcode-select --install" >&2
  exit 1
fi

target="${MINMAP_MAC_TARGET:-aarch64-apple-darwin}"
case "$target" in
  aarch64-apple-darwin) arch_tag="arm64" ;;
  x86_64-apple-darwin) arch_tag="x64" ;;
  *) arch_tag="$target" ;;
esac

if ! rustup target list --installed | grep -Fx "$target" >/dev/null; then
  echo "安装 Rust 目标：$target"
  rustup target add "$target"
fi

version="$(node -p "require('./package.json').version")"
echo "开始构建 Minmap v${version}（${target}）..."

if [[ ! -d node_modules ]]; then
  npm ci
fi
npm run build

# 重映射编译期路径，避免发布包的可执行文件中嵌入本机用户名与 Cargo 缓存路径
export RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$HOME=/build"
# 终端环境若带 CI=true，Tauri 会跳过 Finder 布局脚本，导致 DMG 图标位置与窗口尺寸不生效
unset CI
export TAURI_BUNDLER_DMG_IGNORE_CI=1

# 合并 macOS 专属打包配置（app + dmg + ad-hoc 临时签名），不影响 Windows 的 nsis 配置
npx tauri build --target "$target" --config "$project_root/src-tauri/tauri.macos.conf.json"

bundle_dir="$project_root/src-tauri/target/$target/release/bundle"
app_path="$(find "$bundle_dir" -maxdepth 4 -type d -name '*.app' -print -quit)"
if [[ -z "$app_path" || ! -d "$app_path" ]]; then
  echo "未找到构建出的 .app：$bundle_dir" >&2
  exit 1
fi

# 兜底：确保至少有 ad-hoc 临时签名（Apple Silicon 要求可执行文件已签名；未公证的包首次打开需用户手动放行）
if ! codesign --verify --deep --strict "$app_path" >/dev/null 2>&1; then
  echo "未检测到有效签名，执行 ad-hoc 临时签名..."
  codesign --force --deep --sign - "$app_path"
fi

# 排除 bundle_dmg.sh 的 rw.* 临时镜像（失败中断时可能残留），按修改时间取最新一份最终 DMG
dmg_path="$(
  find "$bundle_dir" -maxdepth 4 -type f -name '*.dmg' ! -name 'rw.*' -exec stat -f '%m %N' {} + \
    | sort -nr | head -n1 | cut -d' ' -f2-
)"
release_dir="$project_root/release"
mkdir -p "$release_dir"

zip_name="Minmap-mac-${arch_tag}.zip"
zip_path="$release_dir/$zip_name"
rm -f "$zip_path" "$zip_path.sha256" "$release_dir/Minmap-mac-${arch_tag}.dmg" "$release_dir/Minmap-mac-${arch_tag}.dmg.sha256"

# ditto 可以保留 .app 的权限、符号链接与扩展属性，适合分发 macOS 应用
ditto -c -k --keepParent "$app_path" "$zip_path"

if [[ -n "$dmg_path" && -f "$dmg_path" ]]; then
  cp -f "$dmg_path" "$release_dir/Minmap-mac-${arch_tag}.dmg"
fi

(
  cd "$release_dir"
  shasum -a 256 "$zip_name" > "$zip_name.sha256"
  if [[ -f "Minmap-mac-${arch_tag}.dmg" ]]; then
    shasum -a 256 "Minmap-mac-${arch_tag}.dmg" > "Minmap-mac-${arch_tag}.dmg.sha256"
  fi
)

echo ""
echo "打包完成（版本 ${version}，${target}）"
echo "  应用包：$app_path"
echo "  压缩包：$zip_path"
echo "  SHA256：$zip_path.sha256"
if [[ -f "$release_dir/Minmap-mac-${arch_tag}.dmg" ]]; then
  echo "  DMG：$release_dir/Minmap-mac-${arch_tag}.dmg"
  echo "  DMG SHA256：$release_dir/Minmap-mac-${arch_tag}.dmg.sha256"
fi
echo ""
echo "发布：把 release/ 下的 Minmap-mac-${arch_tag}.zip / .dmg 及对应 .sha256 上传到同一个 GitHub Release 即可。"
echo "提示：当前使用 ad-hoc 临时签名（未公证），首次打开需到「系统设置 → 隐私与安全性」点击「仍要打开」。"
