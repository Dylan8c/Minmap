//! 便携版在线更新：读取 GitHub Releases Atom 源（不走 API，避免 60 次/小时的限流），
//! 下载便携 zip，解压后通过临时脚本等待当前进程退出并替换应用文件，再重启应用。
//! Windows 使用 PowerShell 替换 exe（更新包含 WebView2Loader.dll 时一并替换）；macOS 解压出新的 Minmap.app，
//! 由 /bin/sh 脚本原子替换当前 .app 并重新打开。
use serde::Serialize;
#[cfg(any(windows, target_os = "macos"))]
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
#[cfg(any(windows, target_os = "macos"))]
use std::fs::File;
#[cfg(windows)]
use std::io::copy;
#[cfg(any(windows, target_os = "macos"))]
use std::io::Read;
#[cfg(any(windows, target_os = "macos"))]
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
#[cfg(any(windows, target_os = "macos"))]
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const REPO: &str = "Dylan8c/Minmap";
/// 便携包固定文件名（不含版本号，版本号由 Release tag 体现），便于在线更新与目录名保持稳定
#[cfg(windows)]
const PORTABLE_ASSET_NAME: &str = "Minmap-win-x64.zip";
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const PORTABLE_ASSET_NAME: &str = "Minmap-mac-arm64.zip";
#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
const PORTABLE_ASSET_NAME: &str = "Minmap-mac-x64.zip";
#[cfg(not(any(windows, target_os = "macos")))]
const PORTABLE_ASSET_NAME: &str = "Minmap-win-x64.zip";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 更新包下载地址前缀。仅 debug 构建允许用环境变量覆盖，供本地模拟更新包做端到端测试
fn release_download_base() -> String {
    #[cfg(debug_assertions)]
    if let Ok(base) = std::env::var("MINMAP_TEST_UPDATE_BASE") {
        let trimmed = base.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    format!("https://github.com/{REPO}/releases/download")
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub version: String,
    pub name: String,
    pub notes: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub size: u64,
    pub published_at: String,
    /// 本次结果并非联网实时获取，而是根据上一次成功检查记录判断为已是最新版
    #[serde(default)]
    pub offline_check: bool,
}

fn parse_version(raw: &str) -> Vec<u64> {
    raw.trim()
        .trim_start_matches(['v', 'V'])
        .split('.')
        .map(|part| {
            let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u64>().unwrap_or(0)
        })
        .collect()
}

pub(crate) fn is_newer(latest: &str, current: &str) -> bool {
    let a = parse_version(latest);
    let b = parse_version(current);
    let len = a.len().max(b.len());
    for i in 0..len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

fn extract_between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = text.find(start)? + start.len();
    let rest = &text[i..];
    let j = rest.find(end)?;
    Some(&rest[..j])
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn extract_attr(attrs: &str, key: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let mut from = 0usize;
    while let Some(pos) = lower[from..].find(key) {
        let idx = from + pos;
        let before_ok = idx == 0 || attrs.as_bytes()[idx - 1].is_ascii_whitespace();
        let after_key = idx + key.len();
        let rest = attrs[after_key..].trim_start();
        if before_ok && rest.starts_with('=') {
            let val = rest[1..].trim_start();
            if let Some(stripped) = val.strip_prefix('"') {
                if let Some(end) = stripped.find('"') {
                    return Some(decode_xml_entities(&stripped[..end]));
                }
            } else if let Some(stripped) = val.strip_prefix('\'') {
                if let Some(end) = stripped.find('\'') {
                    return Some(decode_xml_entities(&stripped[..end]));
                }
            }
        }
        from = after_key;
    }
    None
}

fn trim_line_end(out: &mut String) {
    while out.ends_with(' ') || out.ends_with('\t') {
        out.pop();
    }
}

fn end_md_line(out: &mut String) {
    trim_line_end(out);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn ensure_md_blank_line(out: &mut String) {
    if out.is_empty() {
        return;
    }
    while out.ends_with("\n\n\n") {
        out.pop();
    }
    if !out.ends_with('\n') {
        out.push('\n');
    }
    if !out.ends_with("\n\n") {
        out.push('\n');
    }
}

fn push_md_text(out: &mut String, raw: &str) {
    if raw.is_empty() {
        return;
    }
    let leading = raw.chars().next().map(|c| c.is_whitespace()).unwrap_or(false);
    let trailing = raw.chars().last().map(|c| c.is_whitespace()).unwrap_or(false);
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        if (leading || trailing)
            && !out.is_empty()
            && !out.ends_with('\n')
            && !out.ends_with(' ')
            && !out.ends_with('[')
        {
            out.push(' ');
        }
        return;
    }
    if leading
        && !out.is_empty()
        && !out.ends_with('\n')
        && !out.ends_with(' ')
        && !out.ends_with('[')
    {
        out.push(' ');
    }
    out.push_str(&collapsed);
    if trailing && !out.ends_with(' ') && !out.ends_with('\n') {
        out.push(' ');
    }
}

/// 把 Release 说明的 HTML 转为带层级结构的 Markdown（标题、嵌套列表、段落、链接等），
/// 让更新弹窗能像 GitHub Release 页面一样展示层级关系。
fn html_to_markdown(html: &str) -> String {
    let decoded = decode_xml_entities(html);
    let mut out = String::new();
    let mut lists: Vec<char> = Vec::new();
    let mut links: Vec<Option<String>> = Vec::new();
    let mut in_pre = false;
    let mut pre_buf = String::new();
    let mut i = 0usize;

    while i < decoded.len() {
        let Some(rel) = decoded[i..].find('<') else {
            let text = &decoded[i..];
            if in_pre {
                pre_buf.push_str(&decode_xml_entities(text));
            } else {
                push_md_text(&mut out, text);
            }
            break;
        };
        if rel > 0 {
            let text = &decoded[i..i + rel];
            if in_pre {
                pre_buf.push_str(&decode_xml_entities(text));
            } else {
                push_md_text(&mut out, text);
            }
        }
        let tag_start = i + rel + 1;
        let Some(gt_rel) = decoded[tag_start..].find('>') else {
            break;
        };
        let inner = decoded[tag_start..tag_start + gt_rel].trim();
        i = tag_start + gt_rel + 1;
        if inner.is_empty() || inner.starts_with('!') || inner.starts_with('?') {
            continue;
        }
        let closing = inner.starts_with('/');
        let mut body = if closing { inner[1..].trim_start() } else { inner };
        let self_closing = body.ends_with('/');
        if self_closing {
            body = body[..body.len() - 1].trim_end();
        }
        let mut parts = body.splitn(2, char::is_whitespace);
        let name = parts.next().unwrap_or("").to_ascii_lowercase();
        let attrs = parts.next().unwrap_or("");
        match (name.as_str(), closing) {
            ("h1" | "h2" | "h3" | "h4" | "h5" | "h6", false) => {
                let level: usize = name[1..].parse().unwrap_or(2).clamp(1, 6);
                end_md_line(&mut out);
                ensure_md_blank_line(&mut out);
                out.push_str(&"#".repeat(level));
                out.push(' ');
            }
            ("h1" | "h2" | "h3" | "h4" | "h5" | "h6", true) => {
                end_md_line(&mut out);
                ensure_md_blank_line(&mut out);
            }
            ("p", false) => {
                if lists.is_empty() {
                    end_md_line(&mut out);
                    ensure_md_blank_line(&mut out);
                }
            }
            ("p", true) => {
                end_md_line(&mut out);
                if lists.is_empty() {
                    ensure_md_blank_line(&mut out);
                }
            }
            ("ul", false) => {
                if !lists.is_empty() {
                    end_md_line(&mut out);
                }
                lists.push('u');
            }
            ("ol", false) => {
                if !lists.is_empty() {
                    end_md_line(&mut out);
                }
                lists.push('o');
            }
            ("ul", true) | ("ol", true) => {
                end_md_line(&mut out);
                lists.pop();
                if lists.is_empty() {
                    ensure_md_blank_line(&mut out);
                }
            }
            ("li", false) => {
                end_md_line(&mut out);
                let depth = lists.len().saturating_sub(1);
                for _ in 0..depth {
                    out.push_str("  ");
                }
                if lists.last() == Some(&'o') {
                    out.push_str("1. ");
                } else {
                    out.push_str("- ");
                }
            }
            ("li", true) => end_md_line(&mut out),
            ("br", _) => end_md_line(&mut out),
            ("hr", _) => {
                end_md_line(&mut out);
                ensure_md_blank_line(&mut out);
                out.push_str("---\n");
                ensure_md_blank_line(&mut out);
            }
            ("strong" | "b", false) => out.push_str("**"),
            ("strong" | "b", true) => out.push_str("**"),
            ("em" | "i", false) => out.push('*'),
            ("em" | "i", true) => out.push('*'),
            ("code", false) if !in_pre => out.push('`'),
            ("code", true) if !in_pre => out.push('`'),
            ("pre", false) => {
                in_pre = true;
                pre_buf.clear();
            }
            ("pre", true) => {
                in_pre = false;
                end_md_line(&mut out);
                ensure_md_blank_line(&mut out);
                let content = pre_buf.trim_matches('\n');
                out.push_str("```\n");
                out.push_str(content);
                if !content.is_empty() && !content.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str("```\n");
                ensure_md_blank_line(&mut out);
                pre_buf.clear();
            }
            ("a", false) => {
                let href = extract_attr(attrs, "href").filter(|h| {
                    h.starts_with("http://") || h.starts_with("https://") || h.starts_with("mailto:")
                });
                if href.is_some() {
                    out.push('[');
                }
                links.push(href);
            }
            ("a", true) => {
                if let Some(Some(href)) = links.pop() {
                    out.push_str("](");
                    out.push_str(&href.replace(')', "%29"));
                    out.push(')');
                }
            }
            ("div", false) => {
                if lists.is_empty() {
                    end_md_line(&mut out);
                    ensure_md_blank_line(&mut out);
                }
            }
            ("div", true) => {
                if lists.is_empty() {
                    end_md_line(&mut out);
                    ensure_md_blank_line(&mut out);
                }
            }
            _ => {}
        }
    }
    if in_pre && !pre_buf.is_empty() {
        out.push_str(pre_buf.trim_matches('\n'));
    }
    end_md_line(&mut out);
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    out.trim().to_string()
}

/// 单个 GitHub Release 版本条目
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub tag: String,
    pub version: String,
    pub name: String,
    pub notes: String,
    pub published_at: String,
}

/// 版本管理列表：当前版本 + 可切换的历史/最新版本
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionList {
    pub current_version: String,
    pub releases: Vec<ReleaseInfo>,
    #[serde(default)]
    pub offline_check: bool,
}

/// 从 Release tag 中提取规范版本号，兼容 `v0.2.5` 与误写为 `v.0.2.5` 等带前缀符号的 tag
fn version_from_tag(tag: &str) -> String {
    let rest = tag.trim().trim_start_matches(['v', 'V']);
    let Some(start) = rest.find(|c: char| c.is_ascii_digit()) else {
        return String::new();
    };
    let ver: String = rest[start..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        .collect();
    ver.trim_matches('.').to_string()
}

fn parse_release_entry(entry: &str) -> Option<ReleaseInfo> {
    // <link rel="alternate" type="text/html" href="https://github.com/.../releases/tag/v0.2.0"/>
    let href = entry
        .find("href=\"")
        .and_then(|i| extract_between(&entry[i..], "href=\"", "\""))?;
    let tag = href
        .rsplit("/tag/")
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != href)?;
    let version = version_from_tag(&tag);
    if version.is_empty() || !is_safe_folder_version(&version) {
        return None;
    }
    let title = extract_between(entry, "<title>", "</title>")
        .map(decode_xml_entities)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("Minmap v{version}"));
    let updated = extract_between(entry, "<updated>", "</updated>")
        .unwrap_or("")
        .trim()
        .to_string();
    let notes = extract_between(entry, "<content", "</content>")
        .and_then(|rest| rest.find('>').map(|i| &rest[i + 1..]))
        .map(html_to_markdown)
        .unwrap_or_default();
    Some(ReleaseInfo {
        tag,
        version,
        name: title,
        notes,
        published_at: updated,
    })
}

/// 从 GitHub Releases Atom feed 解析所有发布版本（按源中的最新优先顺序）
pub fn releases_from_atom(xml: &str) -> Vec<ReleaseInfo> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<entry>") {
        let after = &rest[start + "<entry>".len()..];
        let Some(end) = after.find("</entry>") else {
            break;
        };
        if let Some(info) = parse_release_entry(&after[..end]) {
            out.push(info);
        }
        rest = &after[end + "</entry>".len()..];
    }
    out
}

/// 从 GitHub Releases Atom feed 解析最新版本（纯函数，便于单元测试）
pub fn update_info_from_atom(current: &str, xml: &str) -> Result<UpdateInfo, String> {
    let releases = releases_from_atom(xml);
    let latest = releases
        .first()
        .ok_or_else(|| "Release 订阅源中没有发布记录".to_string())?;
    // 便携包使用固定文件名，版本号通过 Release tag 区分
    let asset_name = PORTABLE_ASSET_NAME.to_string();
    let download_url = format!("{}/{}/{}", release_download_base(), latest.tag, asset_name);
    Ok(UpdateInfo {
        available: is_newer(&latest.version, current),
        current_version: current.to_string(),
        version: latest.version.clone(),
        name: latest.name.clone(),
        notes: latest.notes.clone(),
        download_url: Some(download_url),
        asset_name: Some(asset_name),
        size: 0,
        published_at: latest.published_at.clone(),
        offline_check: false,
    })
}

/// 联网检查失败时，用上次成功记录的最新版本兜底：
/// 仅当当前版本不小于已记录的最新版本时，才返回“已是最新版”的离线结果
pub fn offline_latest_info(cached_latest: &str) -> Option<UpdateInfo> {
    let current = env!("CARGO_PKG_VERSION");
    let latest = cached_latest.trim().trim_start_matches(['v', 'V']);
    if latest.is_empty() || is_newer(latest, current) {
        return None;
    }
    Some(UpdateInfo {
        available: false,
        current_version: current.to_string(),
        version: latest.to_string(),
        name: format!("Minmap v{latest}"),
        notes: String::new(),
        download_url: None,
        asset_name: None,
        size: 0,
        published_at: String::new(),
        offline_check: true,
    })
}

fn run_curl(args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("curl");
    cmd.args(args);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("调用系统 curl 失败：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let lower = err.to_lowercase();
        if lower.contains("timed out") {
            return Err("网络连接超时，请检查网络或代理后重试".to_string());
        }
        if lower.contains("could not resolve")
            || lower.contains("failed to connect")
            || lower.contains("connection refused")
        {
            return Err("无法连接更新服务器，请检查网络或代理后重试".to_string());
        }
        return Err(format!("网络请求失败：{err}"));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// 校验是否为 Minmap 更新临时目录名：minmap-update-<版本>-<毫秒时间戳>
fn is_minmap_update_dir_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("minmap-update-") else {
        return false;
    };
    let Some((version, timestamp)) = rest.rsplit_once('-') else {
        return false;
    };
    !version.is_empty()
        && !timestamp.is_empty()
        && timestamp.chars().all(|c| c.is_ascii_digit())
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

fn is_minmap_migrate_dir_name(name: &str) -> bool {
    let Some(ts) = name.strip_prefix("minmap-migrate-") else {
        return false;
    };
    !ts.is_empty() && ts.chars().all(|c| c.is_ascii_digit())
}

/// 识别旧版解压目录名：兼容 `Minmap-x.y.z-win-x64`、`Minmap-x.y.z-win-x64-portable`、
/// `Minmap-win-x64-portable` 等历史命名；已经是标准 `Minmap-win-x64` 时返回 false
pub fn is_legacy_minmap_folder_name(name: &str) -> bool {
    if name == "Minmap-win-x64" {
        return false;
    }
    let Some(rest) = name.strip_prefix("Minmap-") else {
        return false;
    };
    let rest = rest.strip_suffix("-portable").unwrap_or(rest);
    if rest == "win-x64" {
        return true;
    }
    let Some(version) = rest.strip_suffix("-win-x64") else {
        return false;
    };
    if version.is_empty() || !is_safe_folder_version(version) {
        return false;
    }
    version.chars().any(|c| c.is_ascii_digit()) && version.split('.').count() >= 2
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LegacyFolderInfo {
    pub old_dir: String,
    pub new_dir: String,
    pub exe_name: String,
}

/// 检测当前运行目录是否仍为旧版带版本号/带 portable 的命名，且同级的 Minmap-win-x64 尚不存在
pub fn legacy_folder_info() -> Option<LegacyFolderInfo> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    let name = dir.file_name()?.to_string_lossy().to_string();
    if !is_legacy_minmap_folder_name(&name) {
        return None;
    }
    let parent = dir.parent()?;
    let target = parent.join("Minmap-win-x64");
    if target.exists() {
        return None;
    }
    let exe_name = exe.file_name()?.to_string_lossy().to_string();
    Some(LegacyFolderInfo {
        old_dir: dir.to_string_lossy().to_string(),
        new_dir: target.to_string_lossy().to_string(),
        exe_name,
    })
}

/// 启动一次性迁移脚本：等待当前进程退出后把旧目录重命名为 Minmap-win-x64 并重启应用
pub fn start_folder_migration() -> Result<(), String> {
    let info = legacy_folder_info()
        .ok_or_else(|| "当前文件夹无需迁移，或目标文件夹 Minmap-win-x64 已存在".to_string())?;
    #[cfg(windows)]
    {
        let old_dir = PathBuf::from(&info.old_dir);
        let new_dir = PathBuf::from(&info.new_dir);
        let old_exe = old_dir.join(&info.exe_name);
        let new_exe = new_dir.join(&info.exe_name);
        let work_dir = std::env::temp_dir().join(format!("minmap-migrate-{}", now_ms()));
        fs::create_dir_all(&work_dir).map_err(|e| format!("创建迁移临时目录失败：{e}"))?;
        let script_path = work_dir.join("migrate-folder.ps1");
        let script = r#"$ErrorActionPreference = 'Stop'
$pidToWait = __PID__
$oldDir = '__OLD_DIR__'
$newDir = '__NEW_DIR__'
$newExe = '__NEW_EXE__'
$oldExe = '__OLD_EXE__'
$workDir = '__WORK_DIR__'
try {
  $p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue
  if ($p) { $p.WaitForExit(20000) | Out-Null }
  Start-Sleep -Milliseconds 500
  $renamed = $false
  for ($i = 0; $i -lt 20; $i++) {
    try {
      Rename-Item -LiteralPath $oldDir -NewName 'Minmap-win-x64' -ErrorAction Stop
      $renamed = $true
      break
    } catch {
      Start-Sleep -Milliseconds 300
    }
  }
  if ($renamed -and (Test-Path -LiteralPath $newExe)) {
    Start-Process -FilePath $newExe -WorkingDirectory $newDir
  } elseif (Test-Path -LiteralPath $oldExe) {
    Start-Process -FilePath $oldExe -WorkingDirectory $oldDir
  }
} catch {}
Start-Sleep -Seconds 1
try { Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
"#
        .replace("__PID__", &std::process::id().to_string())
        .replace("__OLD_DIR__", &ps_quote(&old_dir))
        .replace("__NEW_DIR__", &ps_quote(&new_dir))
        .replace("__NEW_EXE__", &ps_quote(&new_exe))
        .replace("__OLD_EXE__", &ps_quote(&old_exe))
        .replace("__WORK_DIR__", &ps_quote(&work_dir));
        let mut bytes = vec![0xEFu8, 0xBB, 0xBF];
        bytes.extend_from_slice(script.as_bytes());
        fs::write(&script_path, bytes).map_err(|e| format!("写入迁移脚本失败：{e}"))?;
        let mut cmd = Command::new("powershell");
        cmd.current_dir(std::env::temp_dir());
        cmd.args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
            &script_path.to_string_lossy(),
        ]);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::null());
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map_err(|e| format!("启动文件夹迁移脚本失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = info;
        Err("当前仅支持 Windows 平台自动迁移文件夹".to_string())
    }
}

/// 清理上次更新异常中断残留的临时目录。
/// 安全限制：
/// - 只扫描系统临时目录的直接子项，不递归任何用户目录；
/// - 目录名必须严格匹配 `minmap-update-<版本>-<纯数字时间戳>` 或 `minmap-migrate-<纯数字时间戳>`；
/// - 跳过符号链接/重解析点，且 realpath 的父目录必须仍是系统临时目录；
/// - 只清理最后修改时间超过 1 小时的项，避免影响正在进行的更新。
fn cleanup_stale_update_files() {
    let temp = std::env::temp_dir();
    let Ok(temp_canon) = fs::canonicalize(&temp) else {
        return;
    };
    let Ok(entries) = fs::read_dir(&temp) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_minmap_update_dir_name(&name) && !is_minmap_migrate_dir_name(&name) {
            continue;
        }
        let path = temp.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        // 不跟随符号链接 / Windows 重解析点（junction 等）
        if meta.file_type().is_symlink() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                continue;
            }
        }
        if !meta.is_dir() {
            continue;
        }
        // 双重确认解析后的真实路径直接位于系统临时目录下
        let Ok(real) = fs::canonicalize(&path) else {
            continue;
        };
        if real.parent() != Some(temp_canon.as_path()) {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let stale = modified
            .elapsed()
            .map(|d| d.as_secs() >= 3600)
            .unwrap_or(false);
        if !stale {
            continue;
        }
        let _ = fs::remove_dir_all(&path);
    }
}

/// Release 订阅源短时缓存：同一次运行内重复检查更新 / 打开版本列表时避免重复请求 GitHub
const ATOM_CACHE_TTL: Duration = Duration::from_secs(30);

fn atom_cache() -> &'static Mutex<Option<(String, Instant)>> {
    static CACHE: OnceLock<Mutex<Option<(String, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn fetch_releases_atom() -> Result<String, String> {
    if let Ok(guard) = atom_cache().lock() {
        if let Some((text, at)) = guard.as_ref() {
            if at.elapsed() < ATOM_CACHE_TTL {
                return Ok(text.clone());
            }
        }
    }
    // Atom feed 不受 GitHub API 60 次/小时限流影响
    let url = format!("https://github.com/{REPO}/releases.atom");
    let text = run_curl(&[
        "-fsSL",
        "--max-time",
        "15",
        "-H",
        "User-Agent: Minmap-Updater",
        &url,
    ])?;
    if let Ok(mut guard) = atom_cache().lock() {
        *guard = Some((text.clone(), Instant::now()));
    }
    Ok(text)
}

pub fn check_update_impl() -> Result<UpdateInfo, String> {
    cleanup_stale_update_files();
    let text = fetch_releases_atom()?;
    update_info_from_atom(env!("CARGO_PKG_VERSION"), &text)
}

/// 版本列表中最多保留的可回退历史版本数量（低于当前版本的条目）
const MAX_ROLLBACK_VERSIONS: usize = 5;

/// 限制可回退版本数量：高于/等于当前版本的条目全部保留，低于当前版本的最多保留 5 个
pub fn limit_rollback_versions(current: &str, releases: Vec<ReleaseInfo>) -> Vec<ReleaseInfo> {
    let mut out = Vec::with_capacity(releases.len().min(MAX_ROLLBACK_VERSIONS + 1));
    let mut rollbacks = 0usize;
    for release in releases {
        if is_newer(current, &release.version) {
            if rollbacks >= MAX_ROLLBACK_VERSIONS {
                continue;
            }
            rollbacks += 1;
        }
        out.push(release);
    }
    out
}

/// 解析所有可切换版本（支持升级到最新版与最多回退 5 个历史版本）。
/// 仅保留当前平台确实存在可安装更新包（zip + .sha256）的版本；当前版本始终保留用于展示。
pub fn list_versions_impl() -> Result<VersionList, String> {
    cleanup_stale_update_files();
    let text = fetch_releases_atom()?;
    let current = env!("CARGO_PKG_VERSION");
    let all = releases_from_atom(&text);
    let available = filter_releases_with_asset(current, all, |release| {
        release_has_platform_asset(&release.tag, &release.version)
    });
    let releases = limit_rollback_versions(current, available);
    if releases.is_empty() {
        return Err("Release 订阅源中没有发布记录".to_string());
    }
    Ok(VersionList {
        current_version: current.to_string(),
        releases,
        offline_check: false,
    })
}

/// 过滤出当前平台存在可用安装包的版本；当前版本始终保留（仅用于展示“当前版本”）
fn filter_releases_with_asset<F>(
    current: &str,
    releases: Vec<ReleaseInfo>,
    probe: F,
) -> Vec<ReleaseInfo>
where
    F: Fn(&ReleaseInfo) -> bool + Sync,
{
    std::thread::scope(|scope| {
        let handles: Vec<_> = releases
            .into_iter()
            .map(|release| {
                let probe = &probe;
                scope.spawn(move || {
                    let keep = release.version == current || probe(&release);
                    (release, keep)
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .filter_map(|(release, keep)| keep.then_some(release))
            .collect()
    })
}

/// 资产探测结果缓存有效期：同一次运行内重复打开版本列表 / 更新弹窗不再重复探测
const ASSET_CACHE_TTL: Duration = Duration::from_secs(10 * 60);

fn asset_probe_cache() -> &'static Mutex<HashMap<String, (bool, Instant)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (bool, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 确认指定 Release 存在当前平台可用的更新包（zip 及其 .sha256 校验文件）
fn release_has_platform_asset(tag: &str, version: &str) -> bool {
    let key = format!("{tag}|{version}");
    if let Ok(cache) = asset_probe_cache().lock() {
        if let Some((ok, at)) = cache.get(&key) {
            if at.elapsed() < ASSET_CACHE_TTL {
                return *ok;
            }
        }
    }
    let found = probe_platform_asset(tag, version);
    if let Ok(mut cache) = asset_probe_cache().lock() {
        if cache.len() > 64 {
            cache.retain(|_, (_, at)| at.elapsed() < ASSET_CACHE_TTL);
        }
        cache.insert(key, (found, Instant::now()));
    }
    found
}

/// 并发探测所有候选资产名，缩短单个 Release 的探测耗时
fn probe_platform_asset(tag: &str, version: &str) -> bool {
    let base = release_download_base();
    let candidates = release_asset_candidates(version);
    std::thread::scope(|scope| {
        let handles: Vec<_> = candidates
            .into_iter()
            .map(|asset| {
                let url = format!("{base}/{tag}/{asset}");
                scope.spawn(move || url_exists(&url) && url_exists(&format!("{url}.sha256")))
            })
            .collect();
        handles
            .into_iter()
            .any(|handle| handle.join().unwrap_or(false))
    })
}

fn url_exists(url: &str) -> bool {
    let mut cmd = Command::new("curl");
    cmd.args([
        "-fsS",
        "-I",
        "-L",
        "--max-time",
        "12",
        "--connect-timeout",
        "4",
        "-H",
        "User-Agent: Minmap-Updater",
        url,
    ]);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.status().map(|status| status.success()).unwrap_or(false)
}

/// 断网兜底：仅当上次记录的最新版本不高于当前版本时，返回离线的单版本列表
pub fn offline_version_list(cached_latest: &str) -> Option<VersionList> {
    let info = offline_latest_info(cached_latest)?;
    Some(VersionList {
        current_version: info.current_version,
        releases: vec![ReleaseInfo {
            tag: format!("v{}", info.version),
            version: info.version,
            name: info.name,
            notes: String::new(),
            published_at: String::new(),
        }],
        offline_check: true,
    })
}

/// 按版本号尝试常见的 Release 资源命名，返回第一个可用更新包的下载地址
#[cfg(windows)]
fn release_asset_candidates(version: &str) -> Vec<String> {
    vec![
        PORTABLE_ASSET_NAME.to_string(),
        format!("Minmap-{version}-win-x64-portable.zip"),
        format!("Minmap-{version}-win-x64.zip"),
        "Minmap.zip".to_string(),
        format!("Minmap-{version}.zip"),
    ]
}

#[cfg(target_os = "macos")]
fn release_asset_candidates(version: &str) -> Vec<String> {
    vec![
        PORTABLE_ASSET_NAME.to_string(),
        format!("Minmap-{version}-mac-arm64.zip"),
        format!("Minmap-{version}-mac-x64.zip"),
        format!("Minmap-{version}.zip"),
    ]
}

#[cfg(not(any(windows, target_os = "macos")))]
fn release_asset_candidates(version: &str) -> Vec<String> {
    vec![PORTABLE_ASSET_NAME.to_string(), format!("Minmap-{version}.zip")]
}

/// 安装指定版本（可高于当前版本用于升级，也可低于当前版本用于回退）
pub fn install_version_impl(version: &str) -> Result<(), String> {
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = version;
        return Err("当前平台暂不支持应用内更新，请前往 GitHub Releases 手动下载最新版本。".to_string());
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
    let raw = version.trim();
    if !is_safe_folder_version(raw) {
        return Err(format!("版本号无效：{version}"));
    }
    let ver = version_from_tag(raw);
    if ver.is_empty() || !is_safe_folder_version(&ver) {
        return Err(format!("版本号无效：{version}"));
    }
    // 优先沿用 Release 原始 tag（可能形如 v.0.2.5），再尝试规范 tag
    let mut tags: Vec<String> = Vec::new();
    if raw.starts_with(['v', 'V']) {
        tags.push(raw.to_string());
    }
    for candidate in [format!("v{ver}"), format!("V{ver}")] {
        if !tags.contains(&candidate) {
            tags.push(candidate);
        }
    }
    let mut last_err: Option<String> = None;
    for tag in &tags {
        for asset in release_asset_candidates(&ver) {
            let url = format!("{}/{tag}/{asset}", release_download_base());
            match install_update_impl(&url, &ver) {
                Ok(()) => return Ok(()),
                Err(err) => {
                    if err.contains("获取 SHA256 校验文件失败") || err.contains("SHA256 校验失败") {
                        if err.contains("404") {
                            return Err(format!(
                                "v{ver} 未提供 SHA256 校验文件，无法通过应用内安全校验，请手动下载安装"
                            ));
                        }
                        return Err(err);
                    }
                    if err.contains("404") {
                        last_err = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| format!("未找到 v{ver} 可用的便携更新包")))
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("读取更新包失败：{e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("读取更新包失败：{e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

/// 解析 .sha256 文件中的哈希值（支持 "hash  filename" 或只写 hash）
#[cfg(any(windows, target_os = "macos", test))]
fn parse_expected_sha256(text: &str) -> Result<String, String> {
    let hash = text
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("更新包 SHA256 校验文件格式异常".to_string());
    }
    Ok(hash)
}

#[cfg(any(windows, target_os = "macos"))]
fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 提取便携 zip 中的 Minmap.exe 与可选的 WebView2Loader.dll
#[cfg(windows)]
fn extract_portable_zip(zip_path: &Path, out_dir: &Path) -> Result<(PathBuf, Option<PathBuf>), String> {
    fs::create_dir_all(out_dir).map_err(|e| format!("创建临时目录失败：{e}"))?;
    let file = File::open(zip_path).map_err(|e| format!("打开更新包失败：{e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("更新包不是有效的 zip：{e}"))?;
    let mut exe_out: Option<PathBuf> = None;
    let mut dll_out: Option<PathBuf> = None;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取更新包条目失败：{e}"))?;
        let entry_name = entry.name().to_string();
        let base = entry_name.rsplit('/').next().unwrap_or("").to_lowercase();
        let target = if base == "minmap.exe" {
            Some(out_dir.join("Minmap.exe"))
        } else if base == "webview2loader.dll" {
            Some(out_dir.join("WebView2Loader.dll"))
        } else {
            None
        };
        if let Some(target) = target {
            let mut out = File::create(&target).map_err(|e| format!("释放更新文件失败：{e}"))?;
            copy(&mut entry, &mut out).map_err(|e| format!("写入更新文件失败：{e}"))?;
            if base == "minmap.exe" {
                exe_out = Some(target);
            } else {
                dll_out = Some(target);
            }
        }
    }
    let exe = exe_out.ok_or_else(|| "更新包中未找到 Minmap.exe".to_string())?;
    Ok((exe, dll_out))
}

#[cfg(windows)]
fn ps_quote(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "''")
}

/// 更新目录名只允许安全的版本字符，避免被用来拼出意外路径
fn is_safe_folder_version(version: &str) -> bool {
    !version.is_empty()
        && !version.contains("..")
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

#[cfg(windows)]
fn write_update_script(
    script_path: &Path,
    pid: u32,
    src_exe: &Path,
    src_dll: Option<&Path>,
    dst_exe: &Path,
    dst_dir: &Path,
    zip_path: &Path,
) -> Result<(), String> {
    let dst_dll = dst_dir.join("WebView2Loader.dll");
    let src_dll_str = src_dll.map(ps_quote).unwrap_or_default();
    let work_dir = zip_path.parent().unwrap_or_else(|| Path::new(""));
    let script = include_str!("update_helper.ps1")
        .replace("__PID__", &pid.to_string())
        .replace("__SRC_EXE__", &ps_quote(src_exe))
        .replace("__SRC_DLL__", &src_dll_str)
        .replace("__DST_EXE__", &ps_quote(dst_exe))
        .replace("__DST_DLL__", &ps_quote(&dst_dll))
        .replace("__DST_DIR__", &ps_quote(dst_dir))
        .replace("__ZIP__", &ps_quote(zip_path))
        .replace("__SCRIPT__", &ps_quote(script_path))
        .replace("__WORK_DIR__", &ps_quote(work_dir));
    // PowerShell 5 需要 BOM 才能正确识别 UTF-8 路径（支持中文用户名目录）
    let mut bytes = vec![0xEFu8, 0xBB, 0xBF];
    bytes.extend_from_slice(script.as_bytes());
    fs::write(script_path, bytes).map_err(|e| format!("写入更新脚本失败：{e}"))
}

#[cfg(target_os = "macos")]
fn sh_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

/// 从当前可执行文件路径反推所在的 .app 应用包
#[cfg(target_os = "macos")]
fn current_app_bundle() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败：{e}"))?;
    exe.ancestors()
        .find(|p| {
            p.extension()
                .map(|ext| ext.eq_ignore_ascii_case("app"))
                .unwrap_or(false)
        })
        .map(Path::to_path_buf)
        .ok_or_else(|| {
            "当前未在 Minmap.app 应用包内运行，无法应用内更新，请从「应用程序」中的 Minmap 启动后重试"
                .to_string()
        })
}

#[cfg(target_os = "macos")]
fn dir_is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".minmap-write-test-{}", std::process::id()));
    match fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// macOS 更新安装：用 ditto 解压并校验新 .app，生成脚本等待当前进程退出后原子替换并重新打开
#[cfg(target_os = "macos")]
fn schedule_macos_replace(zip_path: &Path, work_dir: &Path) -> Result<(), String> {
    let dst_app = current_app_bundle()?;
    if dst_app.starts_with("/Volumes") {
        return Err(
            "当前正从磁盘映像（DMG）运行，无法直接更新；请先将 Minmap.app 拖入「应用程序」并重新打开后再更新"
                .to_string(),
        );
    }
    let dst_parent = dst_app
        .parent()
        .ok_or_else(|| "获取应用所在目录失败".to_string())?
        .to_path_buf();
    if !dir_is_writable(&dst_parent) {
        return Err(format!(
            "没有权限写入应用目录 {}，请将 Minmap.app 放到「应用程序」后重试",
            dst_parent.to_string_lossy()
        ));
    }

    let extract_dir = work_dir.join("new");
    fs::create_dir_all(&extract_dir).map_err(|e| format!("创建更新临时目录失败：{e}"))?;
    let status = Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(zip_path)
        .arg(&extract_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("解压更新包失败：{e}"))?;
    if !status.success() {
        return Err("解压更新包失败（ditto 退出异常）".to_string());
    }
    let src_app = extract_dir.join("Minmap.app");
    if !src_app.is_dir() {
        return Err("更新包中未找到 Minmap.app".to_string());
    }
    // 至少确认新 .app 具备有效签名，避免损坏或被替换的应用包直接覆盖安装
    let verify = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&src_app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("校验更新包签名失败：{e}"))?;
    if !verify.success() {
        return Err("更新包中的 Minmap.app 签名校验失败，已取消更新".to_string());
    }

    let script_path = work_dir.join("apply-update.sh");
    let new_app = dst_parent.join(format!(
        "{}.new",
        dst_app
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Minmap.app")
    ));
    let script = format!(
        r#"#!/bin/sh
while kill -0 {pid} 2>/dev/null; do sleep 0.2; done
sleep 0.3
rm -rf {new_app}
/usr/bin/ditto {src_app} {new_app} || exit 1
/bin/rm -rf {dst_app}
/bin/mv {new_app} {dst_app} || exit 1
/usr/bin/xattr -dr com.apple.quarantine {dst_app} 2>/dev/null || true
/usr/bin/open -n {dst_app}
/bin/rm -rf {work_dir}
"#,
        pid = std::process::id(),
        new_app = sh_quote(&new_app),
        src_app = sh_quote(&src_app),
        dst_app = sh_quote(&dst_app),
        work_dir = sh_quote(work_dir),
    );
    fs::write(&script_path, script).map_err(|e| format!("写入更新脚本失败：{e}"))?;
    Command::new("/bin/sh")
        .arg(&script_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动更新脚本失败：{e}"))?;
    Ok(())
}

pub fn install_update_impl(url: &str, version: &str) -> Result<(), String> {
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (url, version);
        return Err("当前平台暂不支持应用内更新，请前往 GitHub Releases 手动下载最新版本。".to_string());
    }
    #[cfg(any(windows, target_os = "macos"))]
    {
    // 只允许从本仓库的 Release 下载，避免被任意链接利用（debug 构建可由 MINMAP_TEST_UPDATE_BASE 指向本地模拟源）
    let prefix = format!("{}/", release_download_base());
    if !url.starts_with(&prefix) {
        return Err("更新地址无效：仅允许从 Minmap 官方 GitHub Release 下载".to_string());
    }
    let folder_version = version.trim().trim_start_matches(['v', 'V']);
    if !is_safe_folder_version(folder_version) {
        return Err(format!("更新版本号无效：{version}"));
    }

    #[cfg(windows)]
    let (dst_exe, dst_dir) = {
        let current_exe = std::env::current_exe().map_err(|e| format!("获取程序路径失败：{e}"))?;
        let dst_dir = current_exe
            .parent()
            .ok_or_else(|| "获取程序所在目录失败".to_string())?
            .to_path_buf();
        let dst_name = current_exe
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Minmap.exe".to_string());
        let dst_exe = dst_dir.join(&dst_name);
        (dst_exe, dst_dir)
    };

    cleanup_stale_update_files();
    let work_dir = std::env::temp_dir().join(format!("minmap-update-{}-{}", folder_version, now_ms()));
    fs::create_dir_all(&work_dir).map_err(|e| format!("创建更新临时目录失败：{e}"))?;
    let result = (|| -> Result<(), String> {
        let zip_path = work_dir.join("update.zip");
        let zip_str = zip_path.to_string_lossy().to_string();
        // 校验只针对初始地址（由本仓库 Release 拼接）；GitHub 下载会 302 重定向到
        // release-assets.githubusercontent.com 等 CDN，由 curl -L 自动跟随。
        // 限制重定向只允许 HTTPS 且最多 5 跳，避免被降级到不安全协议或无限跳转。
        run_curl(&[
            "-fsSL",
            "--max-time",
            "180",
            "--retry",
            "2",
            "--max-redirs",
            "5",
            "--proto-redir",
            "=https",
            "-o",
            &zip_str,
            url,
        ])?;
        let meta = fs::metadata(&zip_path).map_err(|e| format!("下载更新包失败：{e}"))?;
        if meta.len() < 100_000 {
            return Err("下载的更新包异常（文件过小）".to_string());
        }

        // 下载同版本的 .sha256 文件并校验更新包完整性，防止下载损坏或被替换
        let sha_url = format!("{url}.sha256");
        let sha_text = run_curl(&[
            "-fsSL",
            "--max-time",
            "15",
            "-H",
            "User-Agent: Minmap-Updater",
            &sha_url,
        ])
        // 失败时闭包直接返回 Err，由外层统一清理整个 work_dir（包含已下载的 zip）
        .map_err(|e| format!("获取 SHA256 校验文件失败（请确认 Release 已上传 .sha256 文件）：{e}"))?;
        let expected = parse_expected_sha256(&sha_text)?;
        let actual = sha256_file(&zip_path)?;
        if actual != expected {
            return Err(format!(
                "更新包 SHA256 校验失败，已取消更新（期望 {expected}，实际 {actual}）"
            ));
        }

        #[cfg(windows)]
        {
            let (src_exe, src_dll) = extract_portable_zip(&zip_path, &work_dir.join("new"))?;
            let script_path = work_dir.join("apply-update.ps1");
            write_update_script(
                &script_path,
                std::process::id(),
                &src_exe,
                src_dll.as_deref(),
                &dst_exe,
                &dst_dir,
                &zip_path,
            )?;
            let mut cmd = Command::new("powershell");
            // 关键：脚本进程不能以程序所在目录作为工作目录，否则 Windows 会因目录被占用而无法重命名旧版本目录
            cmd.current_dir(std::env::temp_dir());
            cmd.args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                &script_path.to_string_lossy(),
            ]);
            cmd.stdin(Stdio::null());
            cmd.stdout(Stdio::null());
            cmd.stderr(Stdio::null());
            cmd.creation_flags(CREATE_NO_WINDOW);
            cmd.spawn().map_err(|e| format!("启动更新脚本失败：{e}"))?;
            Ok(())
        }
        #[cfg(target_os = "macos")]
        {
            schedule_macos_replace(&zip_path, &work_dir)
        }
    })();
    // 准备阶段失败（下载/校验/解压/启动脚本失败）时立即清理临时目录；
    // 成功时不能删除，因为已启动的更新脚本后续还要从该目录读取新 exe/dll，
    // 脚本执行完会自动清理，异常残留则由下次启动时的 cleanup_stale_update_files 兜底。
    if result.is_err() {
        let _ = fs::remove_dir_all(&work_dir);
    }
    result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn sh_quote_escapes_single_quotes() {
        assert_eq!(
            sh_quote(std::path::Path::new("/a b/Minmap.app")),
            "'/a b/Minmap.app'"
        );
        assert_eq!(
            sh_quote(std::path::Path::new("/tmp/it's.app")),
            "'/tmp/it'\\''s.app'"
        );
    }

    #[test]
    fn version_compare() {
        assert!(is_newer("0.2.0", "0.1.0"));
        assert!(is_newer("v0.10.0", "0.9.9"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.0-beta", "0.1.0"));
        assert!(is_newer("1.0.0", "0.9.9"));
    }

    #[test]
    fn legacy_folder_name_detection() {
        assert!(is_legacy_minmap_folder_name("Minmap-0.2.0-win-x64"));
        assert!(is_legacy_minmap_folder_name("Minmap-0.2.2-win-x64-portable"));
        assert!(is_legacy_minmap_folder_name("Minmap-win-x64-portable"));
        assert!(!is_legacy_minmap_folder_name("Minmap-win-x64"));
        assert!(!is_legacy_minmap_folder_name("Minmap-win-x64-new"));
        assert!(!is_legacy_minmap_folder_name("Minmap-foo-win-x64"));
        assert!(!is_legacy_minmap_folder_name("Other-0.2.2-win-x64"));
        assert!(is_minmap_migrate_dir_name("minmap-migrate-1735000000000"));
        assert!(!is_minmap_migrate_dir_name("minmap-migrate-abc"));
    }

    #[test]
    fn offline_latest_detection() {
        let current = env!("CARGO_PKG_VERSION");
        let same = offline_latest_info(current).expect("当前版本应判定为已是最新");
        assert!(!same.available);
        assert!(same.offline_check);
        assert_eq!(same.current_version, current);
        assert_eq!(same.version, current);
        assert!(offline_latest_info(&format!("v{}", current)).is_some());
        assert!(offline_latest_info("0.0.1").is_some());
        assert!(offline_latest_info("99.0.0").is_none());
        assert!(offline_latest_info("").is_none());
    }

    #[test]
    fn folder_version_safety() {
        assert!(is_safe_folder_version("0.2.1"));
        assert!(is_safe_folder_version("0.2.1-beta.1"));
        assert!(!is_safe_folder_version(""));
        assert!(!is_safe_folder_version("../evil"));
        assert!(!is_safe_folder_version("0.2.1/../../x"));
        assert!(!is_safe_folder_version("0.2.1\\x"));
    }

    #[cfg(windows)]
    #[test]
    fn update_script_contains_folder_rename() {
        let dir = std::env::temp_dir().join(format!("minmap-test-script-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let script = dir.join("apply-update.ps1");
        write_update_script(
            &script,
            123,
            Path::new("C:/tmp/new/Minmap.exe"),
            None,
            Path::new("C:/apps/Minmap-0.2.0-win-x64/Minmap.exe"),
            Path::new("C:/apps/Minmap-0.2.0-win-x64"),
            Path::new("C:/tmp/minmap-update/update.zip"),
        )
        .unwrap();
        let text = fs::read_to_string(&script).unwrap();
        assert!(text.contains("$targetName = 'Minmap-win-x64'"));
        assert!(text.contains("Rename-Item -LiteralPath $dstDir -NewName $targetName"));
        assert!(text.contains("Set-Location -LiteralPath $tempRoot"));
        assert!(!text.contains("__NEW_VERSION__"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_dir_name_safety() {
        assert!(is_minmap_update_dir_name("minmap-update-0.2.0-1735000000000"));
        assert!(is_minmap_update_dir_name(
            "minmap-update-0.2.0-beta.1-1735000000000"
        ));
        assert!(!is_minmap_update_dir_name("minmap-update-"));
        assert!(!is_minmap_update_dir_name("minmap-update-0.2.0-abc"));
        assert!(!is_minmap_update_dir_name("minmap-update-foo-bar"));
        assert!(!is_minmap_update_dir_name(
            "minmap-update-1.0.0-123/../Windows"
        ));
        assert!(!is_minmap_update_dir_name("other-folder"));
    }

    #[test]
    fn parse_sha256_file() {
        // sha256("abc") 的标准测试向量
        let hash = parse_expected_sha256(
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD  Minmap-win-x64.zip\n",
        )
        .unwrap();
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(parse_expected_sha256("not-a-hash").is_err());
    }

    #[test]
    fn parse_multiple_releases_and_assets() {
        let xml = r#"<feed>
  <entry>
    <updated>2026-12-25T10:00:00Z</updated>
    <link rel="alternate" href="https://github.com/Dylan8c/Minmap/releases/tag/v0.2.3"/>
    <title>Minmap v0.2.3</title>
    <content type="html">&lt;p&gt;newest&lt;/p&gt;</content>
  </entry>
  <entry>
    <updated>2026-12-24T10:00:00Z</updated>
    <link rel="alternate" href="https://github.com/Dylan8c/Minmap/releases/tag/v0.2.0"/>
    <title>Minmap v0.2.0</title>
    <content type="html">&lt;p&gt;older&lt;/p&gt;</content>
  </entry>
</feed>"#;
        let releases = releases_from_atom(xml);
        assert_eq!(releases.len(), 2);
        assert_eq!(releases[0].version, "0.2.3");
        assert_eq!(releases[0].tag, "v0.2.3");
        assert_eq!(releases[1].version, "0.2.0");
        assert_eq!(releases[1].notes, "older");
        let assets = release_asset_candidates("0.2.0");
        assert_eq!(assets[0], PORTABLE_ASSET_NAME);
        #[cfg(windows)]
        assert!(assets.contains(&"Minmap-0.2.0-win-x64-portable.zip".to_string()));
        #[cfg(target_os = "macos")]
        assert!(assets.contains(&"Minmap-0.2.0-mac-arm64.zip".to_string()));
        assert!(install_version_impl("../evil").is_err());
    }

    #[test]
    fn malformed_release_tag_is_normalized() {
        let xml = r#"<feed>
  <entry>
    <updated>2026-12-28T03:45:36Z</updated>
    <link rel="alternate" href="https://github.com/Dylan8c/Minmap/releases/tag/v.0.2.5"/>
    <title>Minmap v0.2.5</title>
    <content type="html">&lt;p&gt;new&lt;/p&gt;</content>
  </entry>
</feed>"#;
        let releases = releases_from_atom(xml);
        assert_eq!(releases.len(), 1);
        assert_eq!(releases[0].version, "0.2.5");
        assert_eq!(releases[0].tag, "v.0.2.5");
        let info = update_info_from_atom("0.2.4", xml).unwrap();
        assert!(info.available);
        assert_eq!(info.version, "0.2.5");
        let expected_url = format!(
            "{}/v.0.2.5/{}",
            release_download_base(),
            PORTABLE_ASSET_NAME
        );
        assert_eq!(info.download_url.as_deref(), Some(expected_url.as_str()));
        assert!(version_from_tag("v0.2.5-beta.1") == "0.2.5-beta.1");
        assert!(install_version_impl("0.2.5/../../x").is_err());
    }

    #[test]
    fn parse_atom_feed() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.2.0</id>
    <updated>2026-12-24T00:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/Dylan8c/Minmap/releases/tag/v0.2.0"/>
    <title>Minmap v0.2.0</title>
    <content type="html">&lt;h2&gt;更新说明&lt;/h2&gt;&lt;p&gt;新增在线更新&lt;/p&gt;&lt;ul&gt;&lt;li&gt;支持备注预览&lt;/li&gt;&lt;/ul&gt;</content>
  </entry>
</feed>"#;
        let info = update_info_from_atom("0.1.0", xml).unwrap();
        assert!(info.available);
        assert_eq!(info.version, "0.2.0");
        assert_eq!(info.name, "Minmap v0.2.0");
        assert_eq!(info.asset_name.as_deref(), Some(PORTABLE_ASSET_NAME));
        let expected_url = format!(
            "{}/v0.2.0/{}",
            release_download_base(),
            PORTABLE_ASSET_NAME
        );
        assert_eq!(info.download_url.as_deref(), Some(expected_url.as_str()));
        assert!(info.notes.contains("更新说明"));
        assert!(info.notes.contains("支持备注预览"));
        assert!(!info.notes.contains('<'));
        assert_eq!(info.notes, "## 更新说明\n\n新增在线更新\n\n- 支持备注预览");

        let same = update_info_from_atom("0.2.0", xml).unwrap();
        assert!(!same.available);
    }

    #[test]
    fn release_notes_keep_markdown_hierarchy() {
        let html = r#"&lt;h1&gt;Minmap v0.2.6&lt;/h1&gt;&lt;p&gt;本地优先的思维导图工具&lt;/p&gt;&lt;h2&gt;新增&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;MCP 读写服务&lt;ul&gt;&lt;li&gt;读取导图&lt;/li&gt;&lt;li&gt;写入导图&lt;ul&gt;&lt;li&gt;可写权限开关&lt;/li&gt;&lt;/ul&gt;&lt;/li&gt;&lt;/ul&gt;&lt;/li&gt;&lt;li&gt;免费字体&lt;/li&gt;&lt;/ul&gt;&lt;h2&gt;优化&lt;/h2&gt;&lt;ol&gt;&lt;li&gt;样式面板重构&lt;/li&gt;&lt;li&gt;图标库升级&lt;/li&gt;&lt;/ol&gt;&lt;p&gt;支持 &lt;strong&gt;粗体&lt;/strong&gt; 与 &lt;a href=&quot;https://github.com/Dylan8c/Minmap&quot;&gt;仓库链接&lt;/a&gt;&lt;/p&gt;"#;
        let notes = html_to_markdown(html);
        let expected = "# Minmap v0.2.6\n\n本地优先的思维导图工具\n\n## 新增\n\n- MCP 读写服务\n  - 读取导图\n  - 写入导图\n    - 可写权限开关\n- 免费字体\n\n## 优化\n\n1. 样式面板重构\n1. 图标库升级\n\n支持 **粗体** 与 [仓库链接](https://github.com/Dylan8c/Minmap)";
        assert_eq!(notes, expected);
    }

    #[test]
    fn version_list_only_keeps_versions_with_platform_asset() {
        let make = |versions: &[&str]| -> Vec<ReleaseInfo> {
            versions
                .iter()
                .map(|v| ReleaseInfo {
                    tag: format!("v{v}"),
                    version: (*v).to_string(),
                    name: format!("Minmap v{v}"),
                    notes: String::new(),
                    published_at: String::new(),
                })
                .collect()
        };
        // 仅 0.2.6 有当前平台安装包（模拟 macOS 只发布了最新版）：旧版本应被过滤
        let filtered = filter_releases_with_asset("0.2.6", make(&["0.2.6", "0.2.5", "0.2.4"]), |r| {
            r.version == "0.2.6"
        });
        let versions: Vec<&str> = filtered.iter().map(|r| r.version.as_str()).collect();
        assert_eq!(versions, vec!["0.2.6"]);

        // 当前版本自身缺少安装包时也保留用于展示，其余无安装包版本仍过滤
        let filtered2 =
            filter_releases_with_asset("0.2.5", make(&["0.2.6", "0.2.5", "0.2.4"]), |r| {
                r.version == "0.2.6"
            });
        let versions2: Vec<&str> = filtered2.iter().map(|r| r.version.as_str()).collect();
        assert_eq!(versions2, vec!["0.2.6", "0.2.5"]);
    }

    #[test]
    fn rollback_versions_limited_to_five() {
        let make = |versions: &[&str]| -> Vec<ReleaseInfo> {
            versions
                .iter()
                .map(|v| ReleaseInfo {
                    tag: format!("v{v}"),
                    version: (*v).to_string(),
                    name: format!("Minmap v{v}"),
                    notes: String::new(),
                    published_at: String::new(),
                })
                .collect()
        };
        let list = make(&[
            "0.3.0", "0.2.6", "0.2.5", "0.2.4", "0.2.3", "0.2.2", "0.2.1", "0.2.0", "0.1.9",
        ]);
        let limited = limit_rollback_versions("0.2.6", list);
        let versions: Vec<&str> = limited.iter().map(|r| r.version.as_str()).collect();
        assert_eq!(
            versions,
            vec!["0.3.0", "0.2.6", "0.2.5", "0.2.4", "0.2.3", "0.2.2", "0.2.1"]
        );

        // 当前版本低于最新版时：升级版本全部保留，回退版本仍限制为 5 个
        let list2 = make(&[
            "0.4.0", "0.3.0", "0.2.6", "0.2.5", "0.2.4", "0.2.3", "0.2.2", "0.2.1", "0.2.0",
        ]);
        let limited2 = limit_rollback_versions("0.2.6", list2);
        let versions2: Vec<&str> = limited2.iter().map(|r| r.version.as_str()).collect();
        assert_eq!(
            versions2,
            vec!["0.4.0", "0.3.0", "0.2.6", "0.2.5", "0.2.4", "0.2.3", "0.2.2", "0.2.1"]
        );
    }
}
