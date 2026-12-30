mod store;
mod clipboard;
mod mcp;
mod titlebar_hook;
mod updater;
mod xmind;

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

use store::{upsert_recent, AppStore, RecentItem};
use xmind::MapDoc;

/// 待前端消费的启动文件（命令行 / 文件关联 / 第二个实例转发）。
/// 使用全局静态量而非常规 State：macOS 首次通过双击文件启动时 `RunEvent::Opened`
/// 可能早于 `setup` 触发，此时应用 State 尚未注册，存入静态量才不会丢失。
static PENDING_OPEN_FILE: Mutex<Option<String>> = Mutex::new(None);

/// 从命令行参数中提取要打开的 .xmind 文件路径
fn xmind_from_args(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .find(|arg| {
            Path::new(arg.as_str())
                .extension()
                .map(|ext| ext.eq_ignore_ascii_case("xmind"))
                .unwrap_or(false)
        })
        .cloned()
}

fn set_pending_launch_file(path: String) {
    if let Ok(mut pending) = PENDING_OPEN_FILE.lock() {
        *pending = Some(path);
    }
}

/// 取走待打开的启动文件（一次性消费，避免重复打开）
#[tauri::command]
fn take_launch_file() -> Option<String> {
    PENDING_OPEN_FILE
        .lock()
        .ok()
        .and_then(|mut pending| pending.take())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedFile {
    path: String,
    name: String,
    doc: MapDoc,
}

/// 返回给前端的最近文件视图：额外标记文件当前是否仍存在（不写入本地存储）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentItemView {
    path: String,
    name: String,
    opened_at: u64,
    exists: bool,
}

fn recent_views(items: &[RecentItem]) -> Vec<RecentItemView> {
    items
        .iter()
        .map(|r| RecentItemView {
            path: r.path.clone(),
            name: r.name.clone(),
            opened_at: r.opened_at,
            exists: Path::new(&r.path).exists(),
        })
        .collect()
}

#[derive(Serialize)]
struct SavedInfo {
    path: String,
    name: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_stem_name(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未命名".to_string())
}

fn remember_recent(state: &State<'_, AppStore>, path: &Path, name: &str) {
    let path_str = path.to_string_lossy().to_string();
    if let Ok(mut data) = state.data.lock() {
        upsert_recent(
            &mut data.recent,
            RecentItem {
                path: path_str,
                name: name.to_string(),
                opened_at: now_ms(),
            },
        );
    }
    state.save();
}

fn open_file_impl(state: &State<'_, AppStore>, path: &Path) -> Result<OpenedFile, String> {
    let doc = xmind::read_xmind(path)?;
    let name = file_stem_name(path);
    remember_recent(state, path, &name);
    Ok(OpenedFile {
        path: path.to_string_lossy().to_string(),
        name,
        doc,
    })
}

fn pick_file_blocking(app: &tauri::AppHandle, xmind: bool) -> Option<PathBuf> {
    let (tx, rx) = mpsc::channel();
    let mut builder = app.dialog().file();
    if xmind {
        builder = builder.add_filter("XMind 文件", &["xmind"]);
    }
    builder.pick_file(move |fp| {
        let _ = tx.send(fp);
    });
    let picked = rx.recv().ok().flatten()?;
    picked.into_path().ok()
}

fn save_file_blocking(app: &tauri::AppHandle, filter_name: &str, ext: &str, default_name: &str) -> Option<PathBuf> {
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .add_filter(filter_name, &[ext])
        .set_file_name(default_name)
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });
    let picked = rx.recv().ok().flatten()?;
    let mut target = picked.into_path().ok()?;
    let has_ext = target
        .extension()
        .map(|e| e.eq_ignore_ascii_case(ext))
        .unwrap_or(false);
    if !has_ext {
        target.set_extension(ext);
    }
    Some(target)
}

#[tauri::command]
async fn open_xmind_dialog(app: tauri::AppHandle) -> Result<Option<OpenedFile>, String> {
    let Some(path) = pick_file_blocking(&app, true) else {
        return Ok(None);
    };
    let state = app.state::<AppStore>();
    Ok(Some(open_file_impl(&state, &path)?))
}

#[tauri::command]
async fn open_xmind_path(app: tauri::AppHandle, path: String) -> Result<OpenedFile, String> {
    let state = app.state::<AppStore>();
    open_file_impl(&state, Path::new(&path))
}

/// 覆盖已有文件前先备份为 *.xmind.bak；备份失败则中止保存，避免原数据失去保护
fn backup_before_save(target: &Path) -> Result<(), String> {
    if target.exists() {
        if let Some(file_name) = target.file_name() {
            let backup = target.with_file_name(format!("{}.bak", file_name.to_string_lossy()));
            std::fs::copy(target, &backup)
                .map_err(|e| format!("备份原文件失败，已取消保存：{e}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn save_xmind(
    app: tauri::AppHandle,
    path: Option<String>,
    name: Option<String>,
    doc: MapDoc,
    save_as: Option<bool>,
) -> Result<Option<SavedInfo>, String> {
    let target = match path {
        Some(p) if !save_as.unwrap_or(false) && !p.is_empty() => PathBuf::from(p),
        _ => {
            let default_name = format!("{}.xmind", name.unwrap_or_else(|| "未命名".to_string()));
            match save_file_blocking(&app, "XMind 文件", "xmind", &default_name) {
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };
    backup_before_save(&target)?;
    xmind::write_xmind(&target, &doc)?;
    let saved_name = file_stem_name(&target);
    let state = app.state::<AppStore>();
    remember_recent(&state, &target, &saved_name);
    Ok(Some(SavedInfo {
        path: target.to_string_lossy().to_string(),
        name: saved_name,
    }))
}

#[tauri::command]
async fn export_png(
    app: tauri::AppHandle,
    data_url: String,
    suggested_name: Option<String>,
) -> Result<Option<String>, String> {
    let default_name = format!("{}.png", suggested_name.unwrap_or_else(|| "脑图".to_string()));
    let Some(target) = save_file_blocking(&app, "PNG 图片", "png", &default_name) else {
        return Ok(None);
    };
    let b64 = data_url
        .split_once(',')
        .map(|(_, d)| d)
        .unwrap_or(&data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("图片数据无效：{e}"))?;
    std::fs::write(&target, bytes).map_err(|e| format!("写入 PNG 失败：{e}"))?;
    Ok(Some(target.to_string_lossy().to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportedText {
    path: String,
    name: String,
    content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PickedImage {
    data_url: String,
    name: String,
}

const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

fn image_mime_from_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn read_image_path_impl(path: &Path) -> Result<PickedImage, String> {
    let mime = image_mime_from_path(path)
        .ok_or_else(|| "仅支持 PNG / JPEG / GIF / WebP 格式的图片".to_string())?;
    let meta = std::fs::metadata(path).map_err(|e| format!("读取图片失败：{e}"))?;
    if meta.len() == 0 {
        return Err("图片文件为空".to_string());
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err("图片超过 8 MB，请压缩后再插入".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("读取图片失败：{e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "image".to_string());
    Ok(PickedImage {
        data_url: format!("data:{mime};base64,{b64}"),
        name,
    })
}

/// 导出任意格式文件（SVG / Markdown / OPML / PDF / 主题包等，内容以 base64 传入）
#[tauri::command]
async fn export_file(
    app: tauri::AppHandle,
    base64_data: String,
    suggested_name: String,
    ext: String,
    filter_label: String,
) -> Result<Option<String>, String> {
    let safe_ext = ext.trim().trim_start_matches('.').to_lowercase();
    if safe_ext.is_empty()
        || safe_ext.len() > 8
        || !safe_ext.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Err("导出格式无效".to_string());
    }
    let default_name = format!("{}.{}", suggested_name, safe_ext);
    let Some(target) = save_file_blocking(&app, &filter_label, &safe_ext, &default_name) else {
        return Ok(None);
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("导出数据无效：{e}"))?;
    std::fs::write(&target, bytes).map_err(|e| format!("写入文件失败：{e}"))?;
    Ok(Some(target.to_string_lossy().to_string()))
}

/// 选择文本文件并读取内容（用于导入 Markdown / OPML 大纲）
#[tauri::command]
async fn import_text_dialog(app: tauri::AppHandle) -> Result<Option<ImportedText>, String> {
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Markdown / 文本 / OPML / 主题包", &["md", "markdown", "txt", "opml", "json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(picked) = rx.recv().ok().flatten() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    if meta.len() > 8 * 1024 * 1024 {
        return Err("文件超过 8 MB，请拆分后再导入".to_string());
    }
    let content =
        std::fs::read_to_string(&path).map_err(|e| format!("文件不是可识别的文本格式（{e}）"))?;
    let name = file_stem_name(&path);
    Ok(Some(ImportedText {
        path: path.to_string_lossy().to_string(),
        name,
        content,
    }))
}

/// 选择本地图片文件并读取为 dataURL（用于节点插图）
#[tauri::command]
async fn pick_image_dialog(app: tauri::AppHandle) -> Result<Option<PickedImage>, String> {
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .add_filter("图片文件", &["png", "jpg", "jpeg", "gif", "webp"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });
    let Some(picked) = rx.recv().ok().flatten() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    Ok(Some(read_image_path_impl(&path)?))
}

/// 读取指定路径的本地图片文件为 dataURL（用于拖拽插图）
#[tauri::command]
async fn read_image_file(path: String) -> Result<PickedImage, String> {
    read_image_path_impl(Path::new(&path))
}

#[tauri::command]
fn recent_list(state: State<'_, AppStore>) -> Vec<RecentItemView> {
    state
        .data
        .lock()
        .map(|d| recent_views(&d.recent))
        .unwrap_or_default()
}

#[tauri::command]
fn recent_remove(state: State<'_, AppStore>, path: String) -> Vec<RecentItemView> {
    if let Ok(mut data) = state.data.lock() {
        data.recent.retain(|r| r.path != path);
    }
    state.save();
    state
        .data
        .lock()
        .map(|d| recent_views(&d.recent))
        .unwrap_or_default()
}

#[tauri::command]
fn draft_get(state: State<'_, AppStore>) -> Option<Value> {
    let base = store_dir(&state);
    let mut draft = state.data.lock().ok().and_then(|d| d.draft.clone())?;
    store::resolve_asset_refs(&base, &mut draft);
    Some(draft)
}

#[tauri::command]
fn draft_save(state: State<'_, AppStore>, mut draft: Value) -> Result<(), String> {
    let base = store_dir(&state);
    let assets = store::take_assets(&mut draft);
    store::store_assets(&base, &assets);
    {
        let mut data = state.data.lock().map_err(|_| "本地存储锁定失败".to_string())?;
        data.draft = Some(draft);
    }
    state.save();
    Ok(())
}

#[tauri::command]
fn assets_list(state: State<'_, AppStore>) -> Vec<String> {
    store::list_assets(&store_dir(&state))
}

fn store_dir(state: &State<'_, AppStore>) -> PathBuf {
    state.path.parent().map(Path::to_path_buf).unwrap_or_default()
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else {
            std::fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

/// 上一版应用标识符；首次启动新版时自动迁移本地数据到 com.minmap
const PREVIOUS_APP_IDENTIFIER: &str = "com.minmap.desktop";
/// 更早版本应用标识符；首次启动新版时自动迁移本地数据到 com.minmap
const LEGACY_APP_IDENTIFIER: &str = "com.xmindeditor.desktop";

fn migrate_legacy_data_dir(new_dir: &Path, old_dir: &Path) {
    if new_dir == old_dir || !old_dir.is_dir() {
        return;
    }
    let marker = new_dir.join(".migrated-legacy-data");
    if marker.exists() || new_dir.join("store.json").exists() {
        return;
    }
    if std::fs::create_dir_all(new_dir).is_err() {
        return;
    }
    for name in [
        "store.json",
        "mcp-settings.json",
        "storage-settings.json",
        "mcp-calls.json",
    ] {
        let src = old_dir.join(name);
        let dst = new_dir.join(name);
        if src.is_file() && !dst.exists() {
            let _ = std::fs::copy(&src, &dst);
        }
    }
    let old_snaps = old_dir.join("snapshots");
    let new_snaps = new_dir.join("snapshots");
    if old_snaps.is_dir() && !new_snaps.exists() {
        let _ = copy_dir_recursive(&old_snaps, &new_snaps);
    }
    let _ = std::fs::write(&marker, "migrated");
}

/// 保存一条自动历史快照（payload 含 tabs 与 activeTabId）
#[tauri::command]
fn snapshot_save(
    state: State<'_, AppStore>,
    mut payload: Value,
) -> Result<store::SnapshotMeta, String> {
    let base = store_dir(&state);
    let assets = store::take_assets(&mut payload);
    store::store_assets(&base, &assets);
    let suffix = uuid::Uuid::new_v4().to_string();
    store::save_snapshot(&base, &payload, now_ms(), &suffix[..8])
}

#[tauri::command]
fn snapshot_list(state: State<'_, AppStore>) -> Vec<store::SnapshotMeta> {
    store::list_snapshots(&store_dir(&state))
}

#[tauri::command]
fn snapshot_get(state: State<'_, AppStore>, id: String) -> Result<Value, String> {
    store::read_snapshot(&store_dir(&state), &id)
}

#[tauri::command]
fn snapshot_settings(state: State<'_, AppStore>) -> store::SnapshotSettingsInfo {
    store::snapshot_settings_info(&store_dir(&state))
}

fn pick_folder_blocking(app: &tauri::AppHandle, start: Option<PathBuf>) -> Option<PathBuf> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app.dialog().file();
    if let Some(dir) = start {
        if dir.exists() {
            builder = builder.set_directory(dir);
        }
    }
    builder.pick_folder(move |fp| {
        let _ = tx.send(fp);
    });
    let picked = rx.recv().ok().flatten()?;
    picked.into_path().ok()
}

/// 让用户选择新的历史快照存储目录（选择后立即持久化并生效）
#[tauri::command]
async fn snapshot_choose_dir(
    app: tauri::AppHandle,
    state: State<'_, AppStore>,
) -> Result<Option<store::SnapshotSettingsInfo>, String> {
    let base = store_dir(&state);
    let start = store::snapshot_settings_info(&base).effective_dir;
    let Some(dir) = pick_folder_blocking(&app, Some(PathBuf::from(start))) else {
        return Ok(None);
    };
    let info = store::set_snapshot_dir(&base, Some(dir.to_string_lossy().to_string()))?;
    Ok(Some(info))
}

#[tauri::command]
fn snapshot_reset_dir(state: State<'_, AppStore>) -> Result<store::SnapshotSettingsInfo, String> {
    store::set_snapshot_dir(&store_dir(&state), None)
}

#[tauri::command]
fn snapshot_clear(state: State<'_, AppStore>) -> Result<usize, String> {
    store::clear_snapshots(&store_dir(&state))
}

/// 检查 GitHub Latest Release 是否有新版本
/// 记录最近一次确认到的最新 Release 版本（只升不降，回退安装不会把缓存版本降级）
fn remember_latest_version(state: &State<'_, AppStore>, version: &str) {
    let v = version.trim().trim_start_matches(['v', 'V']).to_string();
    if v.is_empty() {
        return;
    }
    let mut changed = false;
    if let Ok(mut data) = state.data.lock() {
        let should_update = match data.last_latest_version.as_deref() {
            Some(old) => updater::is_newer(&v, old),
            None => true,
        };
        if should_update && data.last_latest_version.as_deref() != Some(v.as_str()) {
            data.last_latest_version = Some(v);
            changed = true;
        }
    }
    if changed {
        state.save();
    }
}

#[tauri::command]
fn legacy_folder_info() -> Option<updater::LegacyFolderInfo> {
    updater::legacy_folder_info()
}

#[tauri::command]
fn migrate_legacy_folder() -> Result<(), String> {
    updater::start_folder_migration()
}

#[tauri::command]
async fn check_update(state: State<'_, AppStore>) -> Result<updater::UpdateInfo, String> {
    let result = tauri::async_runtime::spawn_blocking(updater::check_update_impl)
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?;
    match result {
        Ok(info) => {
            remember_latest_version(&state, &info.version);
            Ok(info)
        }
        Err(err) => {
            let cached = state
                .data
                .lock()
                .ok()
                .and_then(|d| d.last_latest_version.clone());
            if let Some(latest) = cached {
                if let Some(info) = updater::offline_latest_info(&latest) {
                    return Ok(info);
                }
                return Err(format!(
                    "{err}（上次检测到新版本 v{}，请稍后重试）",
                    latest.trim_start_matches(['v', 'V'])
                ));
            }
            Err(format!(
                "{err}（当前版本 v{}，无法联网确认是否已是最新版本）",
                env!("CARGO_PKG_VERSION")
            ))
        }
    }
}

/// 获取可升级/可回退的版本列表
#[tauri::command]
async fn list_versions(state: State<'_, AppStore>) -> Result<updater::VersionList, String> {
    let result = tauri::async_runtime::spawn_blocking(updater::list_versions_impl)
        .await
        .map_err(|e| format!("获取版本列表失败：{e}"))?;
    match result {
        Ok(list) => {
            if let Some(latest) = list.releases.first() {
                remember_latest_version(&state, &latest.version);
            }
            Ok(list)
        }
        Err(err) => {
            let cached = state
                .data
                .lock()
                .ok()
                .and_then(|d| d.last_latest_version.clone());
            if let Some(latest) = cached {
                if let Some(list) = updater::offline_version_list(&latest) {
                    return Ok(list);
                }
                return Err(format!(
                    "{err}（上次检测到新版本 v{}，请稍后重试）",
                    latest.trim_start_matches(['v', 'V'])
                ));
            }
            Err(format!(
                "{err}（当前版本 v{}，无法联网确认是否已是最新版本）",
                env!("CARGO_PKG_VERSION")
            ))
        }
    }
}

/// 安装指定版本（支持升级到新版本或回退到旧版本）
#[tauri::command]
async fn install_version(state: State<'_, AppStore>, version: String) -> Result<(), String> {
    let target_version = version.trim().trim_start_matches(['v', 'V']).to_string();
    let requested = target_version.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        updater::install_version_impl(&requested)
    })
    .await
    .map_err(|e| format!("安装指定版本失败：{e}"))?;
    if result.is_ok() {
        remember_latest_version(&state, &target_version);
    }
    result
}

/// 下载并安装便携版更新（调用后会启动替换脚本，前端随后应调用 quit_app 退出）
#[tauri::command]
async fn install_update(
    state: State<'_, AppStore>,
    url: String,
    version: String,
) -> Result<(), String> {
    let target_version = version.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        updater::install_update_impl(&url, &version)
    })
    .await
    .map_err(|e| format!("安装更新失败：{e}"))?;
    if result.is_ok() {
        remember_latest_version(&state, &target_version);
    }
    result
}

/// 立即退出应用（用于在线更新替换文件）
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// 读取系统剪贴板文本（原生实现，不触发 WebView 权限弹窗）
#[tauri::command]
fn clipboard_read_text() -> Result<String, String> {
    clipboard::read_text()
}

/// 写入系统剪贴板文本（原生实现，不触发 WebView 权限弹窗）
#[tauri::command]
fn clipboard_write_text(text: String) -> Result<(), String> {
    clipboard::write_text(&text)
}

/// 读取系统剪贴板中的图片（截图、复制图片或复制图片文件），返回 dataURL
#[tauri::command]
async fn clipboard_read_image() -> Result<Option<String>, String> {
    clipboard::read_image()
}

/// 使用系统默认浏览器打开超链接（仅允许 http(s) / mailto）
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err("仅支持打开 http / https / mailto 链接".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开链接失败：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开链接失败：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("打开链接失败：{e}"))?;
    }
    Ok(())
}

/// MCP 客户端接入信息：同一可执行文件的 `--mcp` 模式作为 stdio MCP 服务
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpInfo {
    command: String,
    args: Vec<String>,
    config_json: String,
    data_dir: String,
    version: String,
}

#[tauri::command]
fn mcp_info(state: State<'_, AppStore>) -> McpInfo {
    let command = std::env::current_exe()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| {
            if cfg!(target_os = "windows") {
                "minmap.exe".to_string()
            } else {
                "minmap".to_string()
            }
        });
    let config = serde_json::json!({
        "mcpServers": {
            "minmap": {
                "command": &command,
                "args": ["--mcp"]
            }
        }
    });
    let config_json = serde_json::to_string_pretty(&config).unwrap_or_default();
    let data_dir = state
        .path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    McpInfo {
        command,
        args: vec!["--mcp".to_string()],
        config_json,
        data_dir,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
fn mcp_get_settings(state: State<'_, AppStore>) -> mcp::McpSettings {
    let dir = state.path.parent().map(Path::to_path_buf).unwrap_or_default();
    mcp::McpSettings::load(&dir)
}

#[tauri::command]
fn mcp_set_settings(
    state: State<'_, AppStore>,
    mcp_state: State<'_, std::sync::Arc<mcp::McpState>>,
    allow_write: bool,
) -> Result<mcp::McpSettings, String> {
    let dir = state.path.parent().map(Path::to_path_buf).unwrap_or_default();
    let settings = mcp::McpSettings { allow_write };
    settings.save(&dir)?;
    mcp_state
        .allow_write
        .store(allow_write, std::sync::atomic::Ordering::SeqCst);
    Ok(settings)
}

#[tauri::command]
fn mcp_call_log(state: State<'_, AppStore>) -> Vec<mcp::McpCallLog> {
    let dir = state.path.parent().map(Path::to_path_buf).unwrap_or_default();
    mcp::load_call_logs(&dir)
}

#[tauri::command]
fn mcp_clear_call_log(state: State<'_, AppStore>) -> Result<usize, String> {
    let dir = state.path.parent().map(Path::to_path_buf).unwrap_or_default();
    mcp::clear_call_logs(&dir)
}

#[tauri::command]
fn mcp_respond(
    mcp_state: State<'_, std::sync::Arc<mcp::McpState>>,
    id: String,
    ok: bool,
    text: Option<String>,
    error: Option<String>,
) {
    if let Ok(mut pending) = mcp_state.pending.lock() {
        if let Some(tx) = pending.remove(&id) {
            let _ = tx.send(serde_json::json!({ "ok": ok, "text": text, "error": error }));
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // `minmap --mcp`：以 stdio MCP 服务模式运行，不启动窗口
    if std::env::args().any(|arg| arg == "--mcp") {
        mcp::run_stdio();
        return;
    }
    let mut builder = tauri::Builder::default();
    // Debug 构建允许与已安装的正式版同时运行，便于开发测试；发布版强制单实例
    if !cfg!(debug_assertions) && std::env::var_os("MINMAP_TEST_DISABLE_SINGLE_INSTANCE").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = xmind_from_args(&argv) {
                set_pending_launch_file(path);
                let _ = app.emit("open-file", ());
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_env = std::env::var_os("MINMAP_USER_DATA");
            let isolate_webview = data_env.is_some() || cfg!(debug_assertions);
            let dir = match &data_env {
                Some(v) => PathBuf::from(v),
                None => {
                    let base = app.path().app_data_dir()?;
                    // Debug 构建使用独立数据目录，避免与正式版争用草稿/设置和 WebView2 目录
                    let new_dir = if cfg!(debug_assertions) {
                        base.join("debug")
                    } else {
                        base.clone()
                    };
                    if let Some(root) = base.parent() {
                        for old_id in [PREVIOUS_APP_IDENTIFIER, LEGACY_APP_IDENTIFIER] {
                            let old_base = root.join(old_id);
                            let old_dir = if cfg!(debug_assertions) {
                                old_base.join("debug")
                            } else {
                                old_base
                            };
                            migrate_legacy_data_dir(&new_dir, &old_dir);
                        }
                    }
                    new_dir
                }
            };
            std::fs::create_dir_all(&dir).ok();
            app.manage(AppStore::load(&dir));
            // MCP 桥接失败不应阻断应用启动（例如桥接文件被杀软 / 索引服务占用）
            match mcp::start_bridge(app.handle().clone(), &dir) {
                Ok(state) => {
                    app.manage(state);
                }
                Err(err) => {
                    eprintln!("MCP 桥接服务未启动：{err}");
                    app.manage(std::sync::Arc::new(mcp::McpState {
                        token: String::new(),
                        allow_write: std::sync::atomic::AtomicBool::new(false),
                        pending: std::sync::Mutex::new(std::collections::HashMap::new()),
                    }));
                }
            }
            let args: Vec<String> = std::env::args().collect();
            if let Some(path) = xmind_from_args(&args) {
                set_pending_launch_file(path);
            }

            // 手动创建主窗口：指定 MINMAP_USER_DATA 时让 WebView2 使用独立数据目录，
            // 避免测试/隔离运行与已打开的应用实例争用同一个 EBWebView 目录
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Minmap")
                .inner_size(1440.0, 920.0)
                .min_inner_size(1024.0, 640.0)
                .center();
            if isolate_webview {
                builder = builder.data_directory(dir.join("webview2"));
            }
            let window = builder.build()?;
            #[cfg(target_os = "windows")]
            titlebar_hook::install(window.hwnd()?.0 as isize);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_xmind_dialog,
            open_xmind_path,
            save_xmind,
            export_png,
            export_file,
            import_text_dialog,
            pick_image_dialog,
            read_image_file,
            recent_list,
            recent_remove,
            draft_get,
            draft_save,
            assets_list,
            snapshot_save,
            snapshot_list,
            snapshot_get,
            snapshot_settings,
            snapshot_choose_dir,
            snapshot_reset_dir,
            snapshot_clear,
            open_url,
            take_launch_file,
            legacy_folder_info,
            migrate_legacy_folder,
            check_update,
            list_versions,
            install_update,
            install_version,
            quit_app,
            clipboard_read_text,
            clipboard_write_text,
            clipboard_read_image,
            mcp_info,
            mcp_get_settings,
            mcp_set_settings,
            mcp_call_log,
            mcp_clear_call_log,
            mcp_respond
        ])
        .build(tauri::generate_context!())
        .expect("启动 Minmap 失败")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            {
                // macOS 通过 Finder 双击 / 打开方式传入文件时不会走命令行参数，而是触发 Opened 事件
                if let tauri::RunEvent::Opened { urls } = event {
                    for url in urls {
                        if let Ok(path) = url.to_file_path() {
                            let is_xmind = path
                                .extension()
                                .map(|ext| ext.eq_ignore_ascii_case("xmind"))
                                .unwrap_or(false);
                            if is_xmind {
                                set_pending_launch_file(path.to_string_lossy().to_string());
                                let _ = app.emit("open-file", ());
                                break;
                            }
                        }
                    }
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, event);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_xmind_launch_argument() {
        let args = vec![
            "minmap.exe".to_string(),
            "--flag".to_string(),
            r"C:\docs\测试用例.xmind".to_string(),
        ];
        assert_eq!(
            xmind_from_args(&args).as_deref(),
            Some(r"C:\docs\测试用例.xmind")
        );

        let upper = vec!["minmap.exe".to_string(), r"C:\docs\A.XMIND".to_string()];
        assert_eq!(xmind_from_args(&upper).as_deref(), Some(r"C:\docs\A.XMIND"));

        let none = vec!["minmap.exe".to_string(), "a.txt".to_string()];
        assert!(xmind_from_args(&none).is_none());
    }

    #[test]
    fn backup_before_save_keeps_previous_content() {
        let dir = std::env::temp_dir().join(format!("minmap-backup-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("demo.xmind");
        std::fs::write(&target, b"old").unwrap();
        backup_before_save(&target).unwrap();
        std::fs::write(&target, b"new").unwrap();
        let backup = dir.join("demo.xmind.bak");
        assert_eq!(std::fs::read(&backup).unwrap(), b"old");
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_valid_image_and_rejects_invalid_format() {
        let dir = std::env::temp_dir().join(format!("minmap-img-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png_path = dir.join("pixel.png");
        std::fs::write(&png_path, [0x89, b'P', b'N', b'G']).unwrap();
        let img = read_image_path_impl(&png_path).unwrap();
        assert_eq!(img.name, "pixel.png");
        assert!(img.data_url.starts_with("data:image/png;base64,"));

        let txt_path = dir.join("note.txt");
        std::fs::write(&txt_path, b"hello").unwrap();
        assert!(read_image_path_impl(&txt_path).is_err());

        let empty_path = dir.join("empty.jpg");
        std::fs::write(&empty_path, b"").unwrap();
        assert!(read_image_path_impl(&empty_path).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
