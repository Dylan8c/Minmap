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

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct PersistedStore {
    #[serde(default)]
    pub recent: Vec<RecentItem>,
    #[serde(default)]
    pub draft: Option<Value>,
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
