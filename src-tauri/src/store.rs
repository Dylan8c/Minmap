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
}
