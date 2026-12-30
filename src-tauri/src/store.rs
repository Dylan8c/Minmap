use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub path: String,
    pub name: String,
    pub opened_at: u64,
}

/// 更新最近文件列表：已存在的文件只刷新名称/时间，保持原有排序位置不变；新文件插入最前面
pub fn upsert_recent(recent: &mut Vec<RecentItem>, item: RecentItem) {
    if let Some(existing) = recent.iter_mut().find(|r| r.path == item.path) {
        existing.name = item.name;
        existing.opened_at = item.opened_at;
        return;
    }
    recent.insert(0, item);
    if recent.len() > 20 {
        recent.truncate(20);
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct PersistedStore {
    #[serde(default)]
    pub recent: Vec<RecentItem>,
    #[serde(default)]
    pub draft: Option<Value>,
    /// 最近一次成功检查/安装到的版本号，用于断网时判断当前是否已是最新版本
    #[serde(default)]
    pub last_latest_version: Option<String>,
}

pub struct AppStore {
    pub data: Mutex<PersistedStore>,
    pub path: PathBuf,
}

impl AppStore {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("store.json");
        let data = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<PersistedStore>(&raw).ok())
            .unwrap_or_default();
        Self {
            data: Mutex::new(data),
            path,
        }
    }

    pub fn save(&self) {
        let snapshot = match self.data.lock() {
            Ok(d) => serde_json::to_string_pretty(&*d).ok(),
            Err(_) => None,
        };
        if let Some(text) = snapshot {
            if let Some(parent) = self.path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Err(err) = fs::write(&self.path, text) {
                eprintln!("保存本地存储失败: {err}");
            }
        }
    }
}

/// 草稿/快照中图片与附件数据的引用前缀，形如 `asset:<sha256>`，实际内容存放在数据目录的 assets/ 下
pub const ASSET_REF_PREFIX: &str = "asset:";

/// 内容寻址资产目录：草稿与快照共用，同一张图片只保存一份
pub fn assets_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("assets")
}

pub fn is_valid_asset_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 从上传载荷中取出 assets 字段（hash → dataURL），避免写入草稿/快照正文
pub fn take_assets(payload: &mut Value) -> Value {
    payload
        .as_object_mut()
        .and_then(|o| o.remove("assets"))
        .unwrap_or(Value::Null)
}

/// 写入新资产：按内容 hash 去重，文件已存在则跳过；先写临时文件再原子重命名
pub fn store_assets(data_dir: &Path, assets: &Value) {
    let Some(map) = assets.as_object() else { return };
    if map.is_empty() {
        return;
    }
    let dir = assets_dir(data_dir);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    for (hash, value) in map {
        if !is_valid_asset_hash(hash) {
            continue;
        }
        let Some(text) = value.as_str() else { continue };
        let target = dir.join(hash);
        if target.is_file() {
            continue;
        }
        let tmp = dir.join(format!("{}.{}.tmp", hash, uuid::Uuid::new_v4()));
        if fs::write(&tmp, text).is_ok() && fs::rename(&tmp, &target).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }
}

/// 列出数据目录中已存在的资产 hash
pub fn list_assets(data_dir: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(assets_dir(data_dir))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().to_string_lossy().to_string();
            if is_valid_asset_hash(&name) {
                Some(name)
            } else {
                None
            }
        })
        .collect();
    out.sort();
    out
}

fn resolve_asset_refs_inner(
    data_dir: &Path,
    value: &mut Value,
    cache: &mut HashMap<String, Option<String>>,
) {
    match value {
        Value::Object(map) => {
            for (key, item) in map.iter_mut() {
                if key == "src" || key == "data" {
                    if let Some(raw) = item.as_str() {
                        if let Some(hash) = raw.strip_prefix(ASSET_REF_PREFIX) {
                            if is_valid_asset_hash(hash) {
                                if !cache.contains_key(hash) {
                                    let content = fs::read_to_string(assets_dir(data_dir).join(hash)).ok();
                                    cache.insert(hash.to_string(), content);
                                }
                                if let Some(Some(text)) = cache.get(hash) {
                                    *item = Value::String(text.clone());
                                    continue;
                                }
                            }
                        }
                    }
                }
                resolve_asset_refs_inner(data_dir, item, cache);
            }
        }
        Value::Array(items) => {
            for item in items {
                resolve_asset_refs_inner(data_dir, item, cache);
            }
        }
        _ => {}
    }
}

/// 将草稿/快照载荷中的 asset:<hash> 引用还原为本地资产内容（dataURL）
pub fn resolve_asset_refs(data_dir: &Path, value: &mut Value) {
    let mut cache = HashMap::new();
    resolve_asset_refs_inner(data_dir, value, &mut cache);
}

/// 自动保存历史快照：每个快照是某一时刻所有打开标签页的文档内容，
/// 用于误操作或异常退出后找回之前的版本。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub time: u64,
    pub label: String,
    pub tab_count: usize,
    pub sheet_count: usize,
    pub node_count: usize,
}

const MAX_SNAPSHOTS: usize = 10;
const STORAGE_SETTINGS_FILE: &str = "storage-settings.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StorageSettings {
    #[serde(default)]
    pub snapshot_dir: Option<String>,
}

/// 历史快照存储位置设置信息（返回给设置界面展示）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotSettingsInfo {
    /// 用户自定义的快照目录；None 表示使用默认目录
    pub snapshot_dir: Option<String>,
    /// 实际生效的快照目录
    pub effective_dir: String,
    /// 默认目录（应用数据目录下的 snapshots）
    pub default_dir: String,
    /// 是否使用了自定义目录
    pub custom: bool,
}

fn load_storage_settings(dir: &Path) -> StorageSettings {
    fs::read_to_string(dir.join(STORAGE_SETTINGS_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_storage_settings(dir: &Path, settings: &StorageSettings) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败：{e}"))?;
    let raw = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(dir.join(STORAGE_SETTINGS_FILE), raw).map_err(|e| format!("保存存储位置设置失败：{e}"))
}

pub fn snapshot_settings_info(dir: &Path) -> SnapshotSettingsInfo {
    let default_dir = dir.join("snapshots");
    let settings = load_storage_settings(dir);
    let custom_dir = settings
        .snapshot_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let effective = custom_dir
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| default_dir.clone());
    SnapshotSettingsInfo {
        custom: custom_dir.is_some(),
        snapshot_dir: custom_dir,
        effective_dir: effective.to_string_lossy().to_string(),
        default_dir: default_dir.to_string_lossy().to_string(),
    }
}

pub fn set_snapshot_dir(dir: &Path, snapshot_dir: Option<String>) -> Result<SnapshotSettingsInfo, String> {
    let clean = snapshot_dir.and_then(|s| {
        let t = s.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    });
    if let Some(ref target) = clean {
        fs::create_dir_all(target).map_err(|e| format!("无法使用该目录：{e}"))?;
    }
    save_storage_settings(
        dir,
        &StorageSettings {
            snapshot_dir: clean,
        },
    )?;
    Ok(snapshot_settings_info(dir))
}

fn count_nodes_value(topic: &Value) -> usize {
    let children = topic.get("children").and_then(|c| c.as_array());
    1 + children
        .map(|arr| arr.iter().map(count_nodes_value).sum())
        .unwrap_or(0)
}

fn snapshot_meta_from_value(v: &Value) -> Option<SnapshotMeta> {
    Some(SnapshotMeta {
        id: v.get("id")?.as_str()?.to_string(),
        time: v.get("time").and_then(|t| t.as_u64()).unwrap_or(0),
        label: v
            .get("label")
            .and_then(|l| l.as_str())
            .unwrap_or("未命名")
            .to_string(),
        tab_count: v.get("tabCount").and_then(|n| n.as_u64()).unwrap_or(0) as usize,
        sheet_count: v.get("sheetCount").and_then(|n| n.as_u64()).unwrap_or(0) as usize,
        node_count: v.get("nodeCount").and_then(|n| n.as_u64()).unwrap_or(0) as usize,
    })
}

fn snapshots_dir(dir: &Path) -> PathBuf {
    let settings = load_storage_settings(dir);
    settings
        .snapshot_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| dir.join("snapshots"))
}

/// 保存一条历史快照并按时间只保留最新的 MAX_SNAPSHOTS 条
pub fn save_snapshot(
    dir: &Path,
    payload: &Value,
    now: u64,
    id_suffix: &str,
) -> Result<SnapshotMeta, String> {
    let snap_dir = snapshots_dir(dir);
    fs::create_dir_all(&snap_dir).map_err(|e| format!("创建快照目录失败：{e}"))?;
    let tabs = payload
        .get("tabs")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut sheet_count = 0usize;
    let mut node_count = 0usize;
    for tab in &tabs {
        if let Some(sheets) = tab.pointer("/doc/sheets").and_then(|v| v.as_array()) {
            sheet_count += sheets.len();
            for sheet in sheets {
                if let Some(root) = sheet.get("root") {
                    node_count += count_nodes_value(root);
                }
            }
        }
    }
    let first_label = tabs
        .iter()
        .filter_map(|t| t.get("fileLabel").and_then(|v| v.as_str()))
        .find(|s| !s.trim().is_empty())
        .unwrap_or("未命名")
        .to_string();
    let label = if tabs.len() > 1 {
        format!("{first_label} 等 {} 个标签页", tabs.len())
    } else {
        first_label
    };
    let clean_suffix: String = id_suffix
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    let id = if clean_suffix.is_empty() {
        format!("snap-{now}")
    } else {
        format!("snap-{now}-{clean_suffix}")
    };
    let meta = SnapshotMeta {
        id: id.clone(),
        time: now,
        label,
        tab_count: tabs.len(),
        sheet_count,
        node_count,
    };
    let record = serde_json::json!({
        "id": meta.id,
        "time": meta.time,
        "label": meta.label,
        "tabCount": meta.tab_count,
        "sheetCount": meta.sheet_count,
        "nodeCount": meta.node_count,
        "tabs": tabs,
        "activeTabId": payload.get("activeTabId").cloned().unwrap_or(Value::Null),
    });
    let text = serde_json::to_string(&record).map_err(|e| e.to_string())?;
    fs::write(snap_dir.join(format!("{id}.json")), text)
        .map_err(|e| format!("写入快照失败：{e}"))?;
    prune_snapshots(&snap_dir, MAX_SNAPSHOTS);
    Ok(meta)
}

fn read_snapshot_file(path: &Path) -> Option<SnapshotMeta> {
    if path.extension().and_then(|s| s.to_str()) != Some("json") {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    snapshot_meta_from_value(&v)
}

fn prune_snapshots(snap_dir: &Path, keep: usize) {
    let mut entries: Vec<(u64, PathBuf)> = fs::read_dir(snap_dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let meta = read_snapshot_file(&path)?;
            Some((meta.time, path))
        })
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in entries.into_iter().skip(keep) {
        let _ = fs::remove_file(path);
    }
}

/// 列出历史快照元信息（按时间倒序）
pub fn list_snapshots(dir: &Path) -> Vec<SnapshotMeta> {
    let mut metas: Vec<SnapshotMeta> = fs::read_dir(snapshots_dir(dir))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| read_snapshot_file(&entry.ok()?.path()))
        .collect();
    metas.sort_by(|a, b| b.time.cmp(&a.time));
    metas
}

/// 清空全部历史快照，返回删除数量；仅删除可识别的快照文件，避免误删自定义目录里的其他 JSON
pub fn clear_snapshots(dir: &Path) -> Result<usize, String> {
    let snap_dir = snapshots_dir(dir);
    let entries = match fs::read_dir(&snap_dir) {
        Ok(e) => e,
        Err(_) => return Ok(0),
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if read_snapshot_file(&path).is_some() {
            fs::remove_file(&path).map_err(|e| format!("删除快照失败：{e}"))?;
            removed += 1;
        }
    }
    Ok(removed)
}

/// 读取指定快照的完整内容（含 tabs 与 activeTabId）；id 仅允许字母数字与 -_
pub fn read_snapshot(dir: &Path, id: &str) -> Result<Value, String> {
    if id.is_empty()
        || id.len() > 80
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("快照 id 无效".to_string());
    }
    let path = snapshots_dir(dir).join(format!("{id}.json"));
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取快照失败：{e}"))?;
    let mut value: Value = serde_json::from_str(&raw).map_err(|e| format!("快照内容无效：{e}"))?;
    resolve_asset_refs(dir, &mut value);
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(path: &str, name: &str, opened_at: u64) -> RecentItem {
        RecentItem {
            path: path.to_string(),
            name: name.to_string(),
            opened_at,
        }
    }

    #[test]
    fn upsert_recent_keeps_existing_order() {
        let mut list = vec![
            item("a.xmind", "A", 3),
            item("b.xmind", "B", 2),
            item("c.xmind", "C", 1),
        ];
        upsert_recent(&mut list, item("c.xmind", "C-renamed", 9));
        assert_eq!(list.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["a.xmind", "b.xmind", "c.xmind"]);
        assert_eq!(list[2].name, "C-renamed");
        assert_eq!(list[2].opened_at, 9);

        upsert_recent(&mut list, item("d.xmind", "D", 10));
        assert_eq!(list.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(), ["d.xmind", "a.xmind", "b.xmind", "c.xmind"]);
    }

    #[test]
    fn upsert_recent_truncates_to_twenty() {
        let mut list: Vec<RecentItem> = (0..20).map(|i| item(&format!("{i}.xmind"), "F", i)).collect();
        upsert_recent(&mut list, item("new.xmind", "New", 99));
        assert_eq!(list.len(), 20);
        assert_eq!(list[0].path, "new.xmind");
        assert!(!list.iter().any(|r| r.path == "19.xmind"));
    }

    #[test]
    fn snapshot_custom_dir_setting() {
        let dir = std::env::temp_dir().join(format!("minmap-snapshot-dir-test-{}", std::process::id()));
        let custom = dir.join("custom-snaps");
        let _ = fs::remove_dir_all(&dir);

        let info = snapshot_settings_info(&dir);
        assert!(!info.custom);
        assert_eq!(info.effective_dir, dir.join("snapshots").to_string_lossy());

        let updated = set_snapshot_dir(&dir, Some(custom.to_string_lossy().to_string())).unwrap();
        assert!(updated.custom);
        assert_eq!(updated.effective_dir, custom.to_string_lossy());
        assert!(custom.exists());

        let payload = serde_json::json!({ "tabs": [{ "doc": { "sheets": [{ "root": { "id": "r", "title": "T", "children": [] } }] }, "fileLabel": "x" }] });
        let meta = save_snapshot(&dir, &payload, 5000, "abcd1234").unwrap();
        assert!(custom.join(format!("{}.json", meta.id)).exists());
        assert_eq!(list_snapshots(&dir).len(), 1);

        let reset = set_snapshot_dir(&dir, None).unwrap();
        assert!(!reset.custom);
        assert!(list_snapshots(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_save_list_prune_and_read() {
        let dir = std::env::temp_dir().join(format!("minmap-snapshot-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let payload = serde_json::json!({
            "tabs": [{
                "path": null,
                "fileLabel": "计划",
                "dirty": true,
                "doc": {
                    "activeSheetId": "s1",
                    "sheets": [{
                        "id": "s1",
                        "title": "画布 1",
                        "structure": "mindmap",
                        "root": {
                            "id": "r",
                            "title": "根",
                            "children": [
                                { "id": "c1", "title": "一", "children": [{ "id": "c2", "title": "二" }] }
                            ]
                        }
                    }]
                }
            }],
            "activeTabId": "t1"
        });
        let first = save_snapshot(&dir, &payload, 1000, "abcd1234").unwrap();
        assert_eq!(first.node_count, 3);
        assert_eq!(first.sheet_count, 1);
        assert_eq!(first.tab_count, 1);
        assert_eq!(first.label, "计划");
        assert_eq!(first.id, "snap-1000-abcd1234");

        let second = save_snapshot(&dir, &payload, 2000, "efgh5678").unwrap();
        let metas = list_snapshots(&dir);
        assert_eq!(metas.len(), 2);
        assert_eq!(metas[0].id, second.id);
        assert_eq!(metas[1].id, first.id);

        let data = read_snapshot(&dir, &first.id).unwrap();
        assert_eq!(data["tabs"][0]["fileLabel"], "计划");
        assert_eq!(data["activeTabId"], "t1");
        assert!(read_snapshot(&dir, "../evil").is_err());

        // 超过上限时自动清理最旧的快照
        for i in 0..(MAX_SNAPSHOTS + 3) {
            save_snapshot(&dir, &payload, 3000 + i as u64, "x").unwrap();
        }
        let metas = list_snapshots(&dir);
        assert_eq!(metas.len(), MAX_SNAPSHOTS);
        assert!(!metas.iter().any(|m| m.time < 3000));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn asset_store_dedupe_and_resolve() {
        let dir = std::env::temp_dir().join(format!("minmap-asset-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let hash = "a".repeat(64);
        let data_url = "data:image/png;base64,AAAA";
        let mut payload = serde_json::json!({
            "assets": { (hash.clone()): data_url },
            "tabs": [{
                "doc": {
                    "image": { "src": format!("asset:{hash}") },
                    "attachments": [{ "data": format!("asset:{hash}") }],
                    "root": { "title": "asset-not-a-ref" }
                }
            }]
        });

        let assets = take_assets(&mut payload);
        assert!(payload.get("assets").is_none());
        store_assets(&dir, &assets);
        let stored = assets_dir(&dir).join(&hash);
        assert!(stored.is_file());

        // 相同 hash 再次上传不会覆盖已有内容（去重）
        let other = serde_json::json!({ (hash.clone()): "data:image/png;base64,BBBB" });
        store_assets(&dir, &other);
        assert_eq!(fs::read_to_string(&stored).unwrap(), data_url);
        assert_eq!(list_assets(&dir), vec![hash.clone()]);

        // 非法 hash 不落盘
        store_assets(&dir, &serde_json::json!({ "../evil": "data:x" }));
        assert_eq!(list_assets(&dir).len(), 1);

        resolve_asset_refs(&dir, &mut payload);
        assert_eq!(payload["tabs"][0]["doc"]["image"]["src"], data_url);
        assert_eq!(payload["tabs"][0]["doc"]["attachments"][0]["data"], data_url);
        assert_eq!(payload["tabs"][0]["doc"]["root"]["title"], "asset-not-a-ref");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_stores_asset_refs_and_resolves_on_read() {
        let dir = std::env::temp_dir().join(format!("minmap-snapshot-asset-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let hash = "b".repeat(64);
        let data_url = "data:image/png;base64,BBBB";
        store_assets(&dir, &serde_json::json!({ (hash.clone()): data_url }));
        let payload = serde_json::json!({
            "tabs": [{
                "fileLabel": "带图文档",
                "doc": {
                    "sheets": [{
                        "root": {
                            "id": "r", "title": "根", "children": [],
                            "image": { "src": format!("asset:{hash}") }
                        }
                    }]
                }
            }],
            "activeTabId": "t1"
        });
        let meta = save_snapshot(&dir, &payload, 1000, "abcd1234").unwrap();
        let raw = fs::read_to_string(dir.join("snapshots").join(format!("{}.json", meta.id))).unwrap();
        // 快照文件里只存引用，不含整段 base64
        assert!(raw.contains(&format!("asset:{hash}")));
        assert!(!raw.contains(data_url));

        let data = read_snapshot(&dir, &meta.id).unwrap();
        assert_eq!(data["tabs"][0]["doc"]["sheets"][0]["root"]["image"]["src"], data_url);
        let _ = fs::remove_dir_all(&dir);
    }
}
