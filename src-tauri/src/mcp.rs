//! 只读 MCP（Model Context Protocol）服务：通过 stdio 与外部 AI 客户端通信，
//! 只读/可选可写的 MCP（Model Context Protocol）服务：通过 stdio 与外部 AI 客户端通信，
//! 读取 Minmap 当前打开的思维导图内容（来自应用自动保存的本地状态 store.json）；
//! 写操作通过本机回环 HTTP 桥接交给正在运行的 Minmap 应用执行，并受用户开关控制。

use std::collections::HashMap;
use std::io::{self, BufRead, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::xmind::{MapDoc, Sheet, Topic};

/// 一个已打开的导图文件（对应应用中的一个标签页）
#[derive(Clone, Debug)]
pub struct OpenMap {
    pub doc: MapDoc,
    pub path: Option<String>,
    pub file_label: String,
    pub updated_ms: u64,
    /// 是否为应用当前正在查看的标签页
    pub is_current_tab: bool,
}

/// Minmap 当前打开的全部思维导图快照（含所有已打开的标签页）
pub struct LiveMap {
    /// 所有已打开的导图文件，按标签栏顺序排列（其中一个标记为当前标签页）
    pub files: Vec<OpenMap>,
}

const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SETTINGS_FILE: &str = "mcp-settings.json";
const BRIDGE_FILE: &str = "mcp-bridge.json";
const CALL_LOG_FILE: &str = "mcp-calls.json";
const MAX_CALL_LOGS: usize = 60;
const WRITE_TOOLS: [&str; 6] = [
    "create_topic",
    "update_topic",
    "delete_topic",
    "move_topic",
    "create_outline",
    "apply_template",
];
/// 不改文档、只操作界面的工具（无需开启可写权限，但需要 Minmap 正在运行）
const UI_TOOLS: [&str; 1] = ["set_view"];

/// MCP 写入权限设置（由用户界面开关控制）
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    #[serde(default)]
    pub allow_write: bool,
}

impl McpSettings {
    pub fn load(dir: &Path) -> Self {
        std::fs::read_to_string(dir.join(SETTINGS_FILE))
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        std::fs::create_dir_all(dir).ok();
        let raw = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(dir.join(SETTINGS_FILE), raw).map_err(|e| format!("保存 MCP 设置失败：{e}"))
    }
}

/// MCP 调用记录（由 `--mcp` 进程写入本地文件，供应用面板查看 AI 连接与调用详情）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpCallLog {
    pub time: u64,
    pub tool: String,
    pub ok: bool,
    pub detail: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 追加一条调用记录（最新在前，最多保留 MAX_CALL_LOGS 条）
pub fn append_call_log(dir: &Path, tool: &str, ok: bool, detail: &str) {
    let path = dir.join(CALL_LOG_FILE);
    let mut list: Vec<McpCallLog> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let detail: String = detail
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let detail: String = detail.chars().take(180).collect();
    list.insert(
        0,
        McpCallLog {
            time: now_ms(),
            tool: tool.to_string(),
            ok,
            detail,
        },
    );
    list.truncate(MAX_CALL_LOGS);
    if let Ok(text) = serde_json::to_string(&list) {
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(path, text);
    }
}

pub fn load_call_logs(dir: &Path) -> Vec<McpCallLog> {
    std::fs::read_to_string(dir.join(CALL_LOG_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// 清空 AI 连接与调用记录文件，返回清空前的记录数量
pub fn clear_call_logs(dir: &Path) -> Result<usize, String> {
    let count = load_call_logs(dir).len();
    match std::fs::remove_file(dir.join(CALL_LOG_FILE)) {
        Ok(_) => Ok(count),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(format!("清空调用记录失败：{e}")),
    }
}

fn log_mcp_exchange(msg: &Value, resp: &Value) {
    let Some(dir) = data_dir() else { return };
    let method = msg.get("method").and_then(|v| v.as_str()).unwrap_or("");
    match method {
        "initialize" => {
            let version = resp
                .pointer("/result/protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let client = msg
                .pointer("/params/clientInfo/name")
                .and_then(|v| v.as_str())
                .unwrap_or("AI 客户端");
            append_call_log(
                &dir,
                "initialize",
                true,
                &format!("{client} 已连接 MCP 服务（协议 {version}）"),
            );
        }
        "tools/call" => {
            let tool = msg
                .pointer("/params/name")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let ok = resp
                .pointer("/result/isError")
                .and_then(|v| v.as_bool())
                .map(|e| !e)
                .unwrap_or(false);
            let detail = resp
                .pointer("/result/content/0/text")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            append_call_log(&dir, tool, ok, detail);
        }
        _ => {}
    }
}

/// 应用侧 MCP 桥接状态：回环 HTTP 端口、访问令牌、写入开关与前端响应通道
pub struct McpState {
    pub token: String,
    pub allow_write: AtomicBool,
    pub pending: Mutex<HashMap<String, mpsc::Sender<Value>>>,
}


/// 定位 Minmap 本地数据目录（与 Tauri app_data_dir 保持一致）
pub fn data_dir() -> Option<PathBuf> {
    if let Some(v) = std::env::var_os("MINMAP_USER_DATA") {
        if !v.is_empty() {
            return Some(PathBuf::from(v));
        }
    }
    if let Some(v) = std::env::var_os("MINMAP_MCP_DATA_DIR") {
        if !v.is_empty() {
            return Some(PathBuf::from(v));
        }
    }
    let base_root = if cfg!(target_os = "windows") {
        let appdata = std::env::var_os("APPDATA")?;
        PathBuf::from(appdata)
    } else if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME")?;
        PathBuf::from(home).join("Library").join("Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))?
    };
    let with_debug = |root: PathBuf| {
        if cfg!(debug_assertions) {
            root.join("debug")
        } else {
            root
        }
    };
    let current = with_debug(base_root.join("com.minmap"));
    if current.exists() {
        return Some(current);
    }
    // 兼容尚未迁移的旧版数据目录：依次回退 com.minmap.desktop 与旧项目名目录
    for old_id in ["com.minmap.desktop", "com.xmindeditor.desktop"] {
        let old_dir = with_debug(base_root.join(old_id));
        if old_dir.exists() {
            return Some(old_dir);
        }
    }
    Some(current)
}

// ---------------- 应用侧回环桥接（写操作实时进入当前文档） ----------------

/// 启动本机回环 HTTP 桥接：命令行 `--mcp` 进程把写操作请求转发给正在运行的应用执行
pub fn start_bridge(app: AppHandle, dir: &Path) -> Result<Arc<McpState>, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("启动 MCP 写入服务失败：{e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().to_string();
    let settings = McpSettings::load(dir);
    let state = Arc::new(McpState {
        token: token.clone(),
        allow_write: AtomicBool::new(settings.allow_write),
        pending: Mutex::new(HashMap::new()),
    });
    let info = json!({ "port": port, "token": token, "pid": std::process::id() });
    std::fs::create_dir_all(dir).ok();
    let text = serde_json::to_string_pretty(&info).unwrap_or_default();
    let bridge_path = dir.join(BRIDGE_FILE);
    let tmp_path = dir.join(format!("{BRIDGE_FILE}.tmp"));
    // 先写临时文件再改名：目标文件被杀软 / 索引服务短暂占用时也能完成替换
    if std::fs::write(&tmp_path, &text)
        .and_then(|_| std::fs::rename(&tmp_path, &bridge_path))
        .is_err()
    {
        let _ = std::fs::remove_file(&tmp_path);
        std::fs::write(&bridge_path, &text)
            .map_err(|e| format!("写入 MCP 服务信息失败：{e}"))?;
    }
    let shared = state.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let app2 = app.clone();
            let st2 = shared.clone();
            std::thread::spawn(move || {
                let _ = handle_bridge_conn(stream, &app2, &st2);
            });
        }
    });
    Ok(state)
}

fn read_http_request(stream: &mut TcpStream) -> Result<(String, String, Vec<u8>), String> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(10))).ok();
    let mut reader = io::BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut line = String::new();
    if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
        return Err("空请求".to_string());
    }
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() < 2 {
        return Err("请求行格式错误".to_string());
    }
    let method = parts[0].to_string();
    let path = parts[1].to_string();
    let mut content_length = 0usize;
    loop {
        line.clear();
        let n = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            }
        }
        if content_length > 2 * 1024 * 1024 {
            return Err("请求体过大".to_string());
        }
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body).map_err(|e| e.to_string())?;
    }
    Ok((method, path, body))
}

fn write_http_response(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let bytes = body.as_bytes();
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(bytes);
    let _ = stream.flush();
}

fn handle_bridge_conn(mut stream: TcpStream, app: &AppHandle, state: &Arc<McpState>) -> Result<(), String> {
    let (method, path, body) = match read_http_request(&mut stream) {
        Ok(v) => v,
        Err(e) => {
            write_http_response(&mut stream, 400, "Bad Request", &json!({"ok": false, "error": e}).to_string());
            return Ok(());
        }
    };
    if method != "POST" || !path.starts_with("/mcp") {
        write_http_response(&mut stream, 404, "Not Found", &json!({"ok": false, "error": "not found"}).to_string());
        return Ok(());
    }
    let req: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            write_http_response(
                &mut stream,
                400,
                "Bad Request",
                &json!({"ok": false, "error": format!("请求 JSON 无效：{e}")}).to_string(),
            );
            return Ok(());
        }
    };
    let token = req.get("token").and_then(|v| v.as_str()).unwrap_or("");
    if token != state.token {
        write_http_response(&mut stream, 403, "Forbidden", &json!({"ok": false, "error": "invalid token"}).to_string());
        return Ok(());
    }
    let tool = req.get("tool").and_then(|v| v.as_str()).unwrap_or("").to_string();
    // 仅写操作需要可写权限；界面定位工具（set_view）不修改文档，无需开启
    if !state.allow_write.load(Ordering::SeqCst) && !UI_TOOLS.contains(&tool.as_str()) {
        write_http_response(
            &mut stream,
            200,
            "OK",
            &json!({"ok": false, "error": "可写权限未开启：请在 Minmap 右上角点击 MCP 图标，打开「允许 AI 修改导图」开关后重试。"})
                .to_string(),
        );
        return Ok(());
    }
    let args = req.get("args").cloned().unwrap_or_else(|| json!({}));
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel();
    if let Ok(mut pending) = state.pending.lock() {
        pending.insert(id.clone(), tx);
    }
    if let Err(e) = app.emit("mcp-request", json!({ "id": id, "tool": tool, "args": args })) {
        if let Ok(mut pending) = state.pending.lock() {
            pending.remove(&id);
        }
        write_http_response(
            &mut stream,
            200,
            "OK",
            &json!({"ok": false, "error": format!("通知 Minmap 界面失败：{e}")}).to_string(),
        );
        return Ok(());
    }
    let result = match rx.recv_timeout(Duration::from_secs(20)) {
        Ok(v) => v,
        Err(_) => {
            if let Ok(mut pending) = state.pending.lock() {
                pending.remove(&id);
            }
            json!({"ok": false, "error": "Minmap 未响应（超时），请确认应用窗口正常并重试。"})
        }
    };
    write_http_response(&mut stream, 200, "OK", &result.to_string());
    Ok(())
}

/// 命令行侧：校验可写权限后通过回环桥接执行写操作
fn bridge_write(tool: &str, args: &Value) -> Result<String, String> {
    if !WRITE_TOOLS.contains(&tool) && !UI_TOOLS.contains(&tool) {
        return Err(format!("未知工具：{tool}"));
    }
    let dir = data_dir().ok_or_else(|| "无法定位 Minmap 数据目录".to_string())?;
    if WRITE_TOOLS.contains(&tool) && !McpSettings::load(&dir).allow_write {
        return Err(
            "可写权限未开启：请在 Minmap 右上角点击 MCP 图标，打开「允许 AI 修改导图」开关后重试。".to_string(),
        );
    }
    call_bridge(&dir, tool, args)
}

fn call_bridge(dir: &Path, tool: &str, args: &Value) -> Result<String, String> {
    let raw = std::fs::read_to_string(dir.join(BRIDGE_FILE))
        .map_err(|_| "Minmap MCP 写入服务未启动，请先打开 Minmap 并保持运行。".to_string())?;
    let info: Value = serde_json::from_str(&raw).map_err(|e| format!("解析 MCP 服务信息失败：{e}"))?;
    let port = info
        .get("port")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "MCP 服务信息缺少端口".to_string())? as u16;
    let token = info
        .get("token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "MCP 服务信息缺少令牌".to_string())?
        .to_string();
    let payload = json!({ "token": token, "tool": tool, "args": args }).to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .map_err(|_| "无法连接 Minmap（可能已关闭），请先打开 Minmap 并保持运行。".to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(25))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(10))).ok();
    let req = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).map_err(|e| format!("发送请求失败：{e}"))?;
    stream.flush().ok();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).map_err(|e| format!("读取响应失败：{e}"))?;
    let text = String::from_utf8_lossy(&resp);
    let (_, body) = text.split_once("\r\n\r\n").ok_or_else(|| "MCP 服务响应格式异常".to_string())?;
    let v: Value = serde_json::from_str(body.trim()).map_err(|e| format!("MCP 服务响应不是有效 JSON：{e}"))?;
    if v.get("ok").and_then(|x| x.as_bool()) == Some(true) {
        Ok(v.get("text").and_then(|x| x.as_str()).unwrap_or("操作成功").to_string())
    } else {
        Err(v.get("error").and_then(|x| x.as_str()).unwrap_or("写入失败").to_string())
    }
}

fn file_updated_ms(path: &std::path::Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0)
        })
}

pub fn load_live_map() -> Result<LiveMap, String> {
    let dir = data_dir().ok_or_else(|| "无法定位 Minmap 数据目录".to_string())?;
    let store_path = dir.join("store.json");
    let raw = std::fs::read_to_string(&store_path).map_err(|_| {
        format!(
            "未找到 Minmap 本地数据（{}）。请先启动 Minmap 并打开或新建一个思维导图。",
            store_path.display()
        )
    })?;
    let updated_ms = file_updated_ms(&store_path);
    parse_store(&raw, updated_ms)
}

fn parse_open_map(tab: &Value, updated_ms: u64, is_current_tab: bool) -> Option<OpenMap> {
    let doc_val = tab.get("doc").filter(|d| !d.is_null())?;
    let doc: MapDoc = serde_json::from_value(doc_val.clone()).ok()?;
    if doc.sheets.is_empty() {
        return None;
    }
    let path = tab
        .get("path")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let file_label = tab
        .get("fileLabel")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            path.as_ref()
                .and_then(|p| std::path::Path::new(p).file_stem().map(|s| s.to_string_lossy().to_string()))
        })
        .unwrap_or_else(|| "未命名".to_string());
    Some(OpenMap {
        doc,
        path,
        file_label,
        updated_ms,
        is_current_tab,
    })
}

fn parse_store(raw: &str, updated_ms: u64) -> Result<LiveMap, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| format!("解析 Minmap 本地数据失败：{e}"))?;
    let draft = v.get("draft").filter(|d| !d.is_null());
    let Some(draft) = draft else {
        return Err("Minmap 当前没有打开的思维导图，请先在应用中打开或新建一个导图。".to_string());
    };
    if draft.get("closed").and_then(|x| x.as_bool()).unwrap_or(false) {
        return Err("Minmap 当前没有打开的思维导图，请先在应用中打开或新建一个导图。".to_string());
    }

    // 优先从多标签页 tabs 中读取全部已打开的导图文件
    let active_tab_id = draft
        .get("activeTabId")
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let mut files: Vec<OpenMap> = Vec::new();
    let mut current_pos: Option<usize> = None;
    if let Some(tabs) = draft.get("tabs").and_then(|t| t.as_array()) {
        for tab in tabs {
            if let Some(open) = parse_open_map(tab, updated_ms, false) {
                let tab_id = tab.get("id").and_then(|x| x.as_str()).unwrap_or("");
                if !active_tab_id.is_empty() && tab_id == active_tab_id {
                    current_pos = Some(files.len());
                }
                files.push(open);
            }
        }
    }
    if files.is_empty() {
        // 兼容旧草稿：没有 tabs 时只包含当前文档
        if let Some(open) = parse_open_map(draft, updated_ms, true) {
            files.push(open);
            current_pos = Some(0);
        }
    }
    if files.is_empty() {
        return Err("Minmap 当前没有可读取的文档内容，请先在应用中打开或新建一个导图。".to_string());
    }
    let pos = current_pos.unwrap_or(0);
    files[pos].is_current_tab = true;
    Ok(LiveMap { files })
}

fn iso_time(ms: u64) -> String {
    let secs = ms / 1000;
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    // Howard Hinnant civil_from_days：把 Unix 天数转成公历年月日
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02} {hour:02}:{min:02}:{sec:02} UTC")
}

fn structure_label(mode: &str) -> &'static str {
    match mode {
        "logical-right" => "逻辑图（向右）",
        "logical-left" => "逻辑图（向左）",
        "mindmap" => "思维导图",
        "org" => "组织结构图",
        "timeline" => "时间轴",
        "fishbone" => "鱼骨图",
        _ => "逻辑图（向右）",
    }
}

fn count_nodes(t: &Topic) -> usize {
    1 + t.children.iter().map(count_nodes).sum::<usize>()
}

fn active_sheet_index(doc: &MapDoc) -> usize {
    doc.sheets
        .iter()
        .position(|s| s.id == doc.active_sheet_id)
        .unwrap_or(0)
}

fn write_outline(t: &Topic, depth: usize, out: &mut String) {
    let indent = "  ".repeat(depth);
    let title = t.title.replace(['\r', '\n'], " ");
    let title = title.trim();
    let mut line = format!("{indent}- ");
    if let Some(icon) = t.icon.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        line.push_str(icon);
        line.push(' ');
    }
    line.push_str(if title.is_empty() { "（未命名）" } else { title });
    if let Some(labels) = &t.labels {
        let clean: Vec<&str> = labels.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        if !clean.is_empty() {
            line.push_str(&format!(" [标签: {}]", clean.join(", ")));
        }
    }
    if let Some(href) = t.href.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        line.push_str(&format!(" [链接: {href}]"));
    }
    if let Some(task) = &t.task {
        let done = task.done == Some(true);
        let progress = task.progress.unwrap_or(if done { 100 } else { 0 });
        let mut parts: Vec<String> = Vec::new();
        if done {
            parts.push("已完成".to_string());
        } else if progress > 0 {
            parts.push(format!("进行中 {progress}%"));
        } else {
            parts.push("未开始".to_string());
        }
        if let Some(a) = task.assignee.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(format!("负责人 @{a}"));
        }
        if let Some(d) = task.due.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            parts.push(format!("截止 {d}"));
        }
        line.push_str(&format!(" [任务: {}]", parts.join(" · ")));
    }
    line.push('\n');
    out.push_str(&line);
    if let Some(note) = &t.note {
        let trimmed = note.trim();
        if !trimmed.is_empty() {
            for (i, nl) in trimmed.lines().enumerate() {
                if i == 0 {
                    out.push_str(&format!("{indent}  > 备注：{}\n", nl.trim_end()));
                } else {
                    out.push_str(&format!("{indent}  > {}\n", nl.trim_end()));
                }
            }
        }
    }
    for c in &t.children {
        write_outline(c, depth + 1, out);
    }
}

fn file_display_path(file: &OpenMap) -> String {
    file.path
        .clone()
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "未保存到文件".to_string())
}

/// 解析参数 file：支持文件序号、文件标题、路径、current 或 all；返回 (选中的文件列表, 是否显式选择 all)
fn select_files<'a>(
    live: &'a LiveMap,
    arg: Option<&Value>,
) -> Result<(Vec<(usize, &'a OpenMap)>, bool), String> {
    if live.files.is_empty() {
        return Err("Minmap 当前没有打开的思维导图".to_string());
    }
    let files = &live.files;
    let current_idx = files.iter().position(|f| f.is_current_tab).unwrap_or(0);
    let Some(arg) = arg else {
        return Ok((vec![(current_idx, &files[current_idx])], false));
    };
    if arg.is_null() {
        return Ok((vec![(current_idx, &files[current_idx])], false));
    }
    if let Some(n) = arg.as_u64() {
        if n >= 1 && (n as usize) <= files.len() {
            return Ok((vec![(n as usize - 1, &files[n as usize - 1])], false));
        }
        return Err(format!(
            "文件序号 {n} 超出范围（已打开 {} 个文件）",
            files.len()
        ));
    }
    if let Some(s) = arg.as_str() {
        let t = s.trim();
        if t.is_empty() || t == "current" || t == "当前" {
            return Ok((vec![(current_idx, &files[current_idx])], false));
        }
        if t == "all" || t == "全部" {
            return Ok((files.iter().enumerate().collect(), true));
        }
        if let Ok(n) = t.parse::<usize>() {
            if n >= 1 && n <= files.len() {
                return Ok((vec![(n - 1, &files[n - 1])], false));
            }
            return Err(format!(
                "文件序号 {n} 超出范围（已打开 {} 个文件）",
                files.len()
            ));
        }
        if let Some(i) = files.iter().position(|f| f.path.as_deref() == Some(t)) {
            return Ok((vec![(i, &files[i])], false));
        }
        if let Some(i) = files
            .iter()
            .position(|f| f.file_label.eq_ignore_ascii_case(t))
        {
            return Ok((vec![(i, &files[i])], false));
        }
        if let Some(i) = files.iter().position(|f| {
            f.path
                .as_deref()
                .and_then(|p| std::path::Path::new(p).file_name())
                .map(|n| n.to_string_lossy().eq_ignore_ascii_case(t))
                .unwrap_or(false)
        }) {
            return Ok((vec![(i, &files[i])], false));
        }
        let lower = t.to_lowercase();
        let fuzzy: Vec<usize> = files
            .iter()
            .enumerate()
            .filter(|(_, f)| f.file_label.to_lowercase().contains(&lower))
            .map(|(i, _)| i)
            .collect();
        if fuzzy.len() == 1 {
            let i = fuzzy[0];
            return Ok((vec![(i, &files[i])], false));
        }
        let list = files
            .iter()
            .enumerate()
            .map(|(i, f)| {
                format!(
                    "{}={}{}",
                    i + 1,
                    f.file_label,
                    if f.is_current_tab { "（当前）" } else { "" }
                )
            })
            .collect::<Vec<_>>()
            .join("、");
        return Err(format!(
            "未找到名为「{t}」的已打开文件（已打开：{list}）"
        ));
    }
    Err("参数 file 应为文件序号、文件标题、路径或 all".to_string())
}

fn select_sheets<'a>(
    file: &'a OpenMap,
    arg: Option<&Value>,
    all_by_default: bool,
) -> Result<Vec<(usize, &'a Sheet)>, String> {
    let sheets = &file.doc.sheets;
    if sheets.is_empty() {
        return Err(format!("文件「{}」没有画布", file.file_label));
    }
    let active = active_sheet_index(&file.doc);
    let default_selection = |all: bool| -> Vec<(usize, &'a Sheet)> {
        if all {
            sheets.iter().enumerate().collect()
        } else {
            vec![(active, &sheets[active])]
        }
    };
    let Some(arg) = arg else {
        return Ok(default_selection(all_by_default));
    };
    if arg.is_null() {
        return Ok(default_selection(all_by_default));
    }
    if let Some(n) = arg.as_u64() {
        if n >= 1 && (n as usize) <= sheets.len() {
            return Ok(vec![(n as usize - 1, &sheets[n as usize - 1])]);
        }
        return Err(format!("画布序号 {n} 超出范围（共 {} 个画布）", sheets.len()));
    }
    if let Some(s) = arg.as_str() {
        let t = s.trim();
        if t.is_empty() {
            return Ok(default_selection(all_by_default));
        }
        if t == "current" || t == "当前" {
            return Ok(vec![(active, &sheets[active])]);
        }
        if t == "all" || t == "全部" || t == "全部画布" {
            return Ok(sheets.iter().enumerate().collect());
        }
        if let Ok(n) = t.parse::<usize>() {
            if n >= 1 && n <= sheets.len() {
                return Ok(vec![(n - 1, &sheets[n - 1])]);
            }
            return Err(format!("画布序号 {n} 超出范围（共 {} 个画布）", sheets.len()));
        }
        if let Some(i) = sheets.iter().position(|x| x.title == t) {
            return Ok(vec![(i, &sheets[i])]);
        }
        if let Some(i) = sheets.iter().position(|x| x.title.eq_ignore_ascii_case(t)) {
            return Ok(vec![(i, &sheets[i])]);
        }
        let titles = sheets.iter().map(|s| s.title.clone()).collect::<Vec<_>>().join("、");
        return Err(format!("未找到标题为「{t}」的画布（可用画布：{titles}）"));
    }
    Err("参数 sheet 应为画布序号或画布标题".to_string())
}

fn list_sheets_text(live: &LiveMap, args: &Value) -> Result<String, String> {
    let file_arg = args.get("file");
    let selected: Vec<(usize, &OpenMap)> = if file_arg.is_some() && !file_arg.unwrap().is_null() {
        select_files(live, file_arg)?.0
    } else {
        live.files.iter().enumerate().collect()
    };
    let current_idx = live.files.iter().position(|f| f.is_current_tab).unwrap_or(0);
    let mut out = String::new();
    out.push_str(&format!(
        "已打开的导图文件（共 {} 个，当前第 {} 个）：\n",
        live.files.len(),
        current_idx + 1
    ));
    for (fi, file) in selected {
        let active = active_sheet_index(&file.doc);
        out.push_str(&format!(
            "\n[文件 {}] {}{}\n",
            fi + 1,
            file.file_label,
            if file.is_current_tab { "（当前标签页）" } else { "" }
        ));
        out.push_str(&format!("文件：{}\n", file_display_path(file)));
        out.push_str(&format!("更新时间：{}\n", iso_time(file.updated_ms)));
        out.push_str(&format!(
            "画布（共 {} 个，当前第 {} 个）：\n",
            file.doc.sheets.len(),
            active + 1
        ));
        for (i, s) in file.doc.sheets.iter().enumerate() {
            out.push_str(&format!(
                "{}. {} · 结构 {} · {} 个节点{}\n",
                i + 1,
                s.title,
                structure_label(&s.structure),
                count_nodes(&s.root),
                if file.is_current_tab && i == active { " · 当前画布" } else { "" }
            ));
        }
    }
    Ok(out.trim_end().to_string())
}

fn read_mindmap_text(live: &LiveMap, args: &Value) -> Result<String, String> {
    let format = args
        .get("format")
        .and_then(|v| v.as_str())
        .unwrap_or("markdown")
        .trim()
        .to_lowercase();
    if !format.is_empty() && format != "markdown" && format != "md" && format != "json" {
        return Err("format 仅支持 markdown 或 json".to_string());
    }
    let (selected_files, file_all) = select_files(live, args.get("file"))?;
    let multi_files = file_all || selected_files.len() > 1;
    let mut datasets: Vec<(usize, &OpenMap, Vec<(usize, &Sheet)>)> = Vec::new();
    for (fi, f) in &selected_files {
        let sheets = select_sheets(f, args.get("sheet"), file_all)?;
        datasets.push((*fi, *f, sheets));
    }

    if format == "json" {
        if multi_files {
            let list: Vec<Value> = datasets
                .iter()
                .map(|(fi, f, sheets)| {
                    let active = active_sheet_index(&f.doc);
                    let sheet_list: Vec<Value> = sheets
                        .iter()
                        .map(|(i, s)| {
                            json!({
                                "index": i + 1,
                                "active": *i == active,
                                "nodeCount": count_nodes(&s.root),
                                "sheet": s,
                            })
                        })
                        .collect();
                    json!({
                        "index": fi + 1,
                        "current": f.is_current_tab,
                        "file": f.file_label,
                        "path": f.path,
                        "updatedAt": iso_time(f.updated_ms),
                        "activeSheetIndex": active + 1,
                        "sheets": sheet_list,
                    })
                })
                .collect();
            let payload = json!({ "files": list });
            return serde_json::to_string_pretty(&payload).map_err(|e| e.to_string());
        }
        let (_, f, sheets) = &datasets[0];
        let active = active_sheet_index(&f.doc);
        let list: Vec<Value> = sheets
            .iter()
            .map(|(i, s)| {
                json!({
                    "index": i + 1,
                    "active": *i == active,
                    "nodeCount": count_nodes(&s.root),
                    "sheet": s,
                })
            })
            .collect();
        let payload = json!({
            "source": {
                "file": f.file_label,
                "path": f.path,
                "updatedAt": iso_time(f.updated_ms),
            },
            "activeSheetIndex": active + 1,
            "sheets": list,
        });
        return serde_json::to_string_pretty(&payload).map_err(|e| e.to_string());
    }

    let mut out = String::new();
    if multi_files {
        out.push_str(&format!(
            "# 已打开的思维导图（共 {} 个文件）\n\n",
            datasets.len()
        ));
        for (fi, f, sheets) in &datasets {
            let active = active_sheet_index(&f.doc);
            out.push_str(&format!(
                "## 文件 {}：{}{}\n\n",
                fi + 1,
                f.file_label,
                if f.is_current_tab { "（当前标签页）" } else { "" }
            ));
            out.push_str(&format!("- 文件：{}\n", file_display_path(f)));
            out.push_str(&format!("- 更新时间：{}\n", iso_time(f.updated_ms)));
            out.push_str(&format!(
                "- 画布：{} 个（当前第 {} 个）\n\n",
                f.doc.sheets.len(),
                active + 1
            ));
            let multiple_sheets = sheets.len() > 1;
            for (i, s) in sheets {
                if multiple_sheets {
                    out.push_str(&format!(
                        "### 画布 {}：{}（{} · {} 个节点）\n\n",
                        i + 1,
                        s.title,
                        structure_label(&s.structure),
                        count_nodes(&s.root)
                    ));
                } else {
                    out.push_str(&format!(
                        "### 画布：{}（{} · {} 个节点）\n\n",
                        s.title,
                        structure_label(&s.structure),
                        count_nodes(&s.root)
                    ));
                }
                write_outline(&s.root, 0, &mut out);
                out.push('\n');
            }
        }
    } else {
        let (_, f, sheets) = &datasets[0];
        let active = active_sheet_index(&f.doc);
        out.push_str(&format!("# 思维导图：{}\n\n", f.file_label));
        out.push_str(&format!("- 文件：{}\n", file_display_path(f)));
        out.push_str(&format!("- 更新时间：{}\n", iso_time(f.updated_ms)));
        out.push_str(&format!(
            "- 画布：{} 个（当前第 {} 个）\n\n",
            f.doc.sheets.len(),
            active + 1
        ));
        let multi = sheets.len() > 1;
        for (i, s) in sheets {
            if multi {
                out.push_str(&format!(
                    "## 画布 {}：{}（{} · {} 个节点）\n\n",
                    i + 1,
                    s.title,
                    structure_label(&s.structure),
                    count_nodes(&s.root)
                ));
            } else {
                out.push_str(&format!(
                    "## 画布：{}（{} · {} 个节点）\n\n",
                    s.title,
                    structure_label(&s.structure),
                    count_nodes(&s.root)
                ));
            }
            write_outline(&s.root, 0, &mut out);
            out.push('\n');
        }
    }
    Ok(out.trim_end().to_string() + "\n")
}

fn search_topics_text(live: &LiveMap, args: &Value) -> Result<String, String> {
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if query.is_empty() {
        return Err("缺少必填参数 query（要搜索的关键词）".to_string());
    }
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 100) as usize;
    let (selected_files, file_all) = select_files(live, args.get("file"))?;
    let multi_files = file_all || selected_files.len() > 1;
    let mut selected_sheets: Vec<(String, usize, &Sheet)> = Vec::new();
    for (_, f) in &selected_files {
        for (i, s) in select_sheets(f, args.get("sheet"), file_all)? {
            selected_sheets.push((f.file_label.clone(), i, s));
        }
    }
    let mut matches: Vec<(String, String, String, String, String, String)> = Vec::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        t: &Topic,
        query: &str,
        file_title: &str,
        sheet_title: &str,
        path: &str,
        limit: usize,
        out: &mut Vec<(String, String, String, String, String, String)>,
    ) {
        if out.len() >= limit {
            return;
        }
        let title = t.title.trim();
        let path = if path.is_empty() {
            title.to_string()
        } else {
            format!("{path} / {title}")
        };
        let note = t.note.as_deref().unwrap_or("").to_lowercase();
        let href = t.href.as_deref().unwrap_or("").to_lowercase();
        let labels = t.labels.as_ref().cloned().unwrap_or_default();
        let assignee = t
            .task
            .as_ref()
            .and_then(|x| x.assignee.as_deref())
            .unwrap_or("")
            .to_lowercase();
        let hit = title.to_lowercase().contains(query)
            || note.contains(query)
            || href.contains(query)
            || assignee.contains(query)
            || labels.iter().any(|l| l.to_lowercase().contains(query));
        if hit {
            let clean_labels = labels
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ");
            let clean_note = t
                .note
                .as_deref()
                .unwrap_or("")
                .replace(['\r', '\n'], " ")
                .trim()
                .chars()
                .take(60)
                .collect::<String>();
            out.push((
                t.id.clone(),
                file_title.to_string(),
                sheet_title.to_string(),
                path.clone(),
                if clean_labels.is_empty() { String::new() } else { format!("标签: {clean_labels}") },
                clean_note,
            ));
        }
        for c in &t.children {
            if out.len() >= limit {
                break;
            }
            walk(c, query, file_title, sheet_title, &path, limit, out);
        }
    }

    for (file_title, _, s) in &selected_sheets {
        walk(&s.root, &query, file_title, &s.title, "", limit, &mut matches);
        if matches.len() >= limit {
            break;
        }
    }

    if matches.is_empty() {
        return Ok(format!("未找到匹配「{}」的节点。", query));
    }
    let mut out = format!("找到 {} 个匹配「{}」的节点（最多显示 {limit} 个）：\n", matches.len(), query);
    for (i, (id, file_title, sheet, path, labels, note)) in matches.iter().enumerate() {
        if multi_files {
            out.push_str(&format!(
                "{}. [{id}] {path}（文件：{file_title} · 画布：{sheet}）\n",
                i + 1
            ));
        } else {
            out.push_str(&format!("{}. [{id}] {path}（画布：{sheet}）\n", i + 1));
        }
        if !labels.is_empty() {
            out.push_str(&format!("   - {labels}\n"));
        }
        if !note.is_empty() {
            out.push_str(&format!("   - 备注：{note}\n"));
        }
    }
    Ok(out.trim_end().to_string())
}

fn tools_list() -> Value {
    json!({
        "tools": [
            {
                "name": "list_sheets",
                "description": "列出 Minmap 中所有已打开的导图文件及其画布（标题、结构、节点数量与当前画布），不返回具体节点内容；默认列出全部已打开文件。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "file": {
                            "type": "string",
                            "description": "只看某个文件：文件序号（从 1 开始，见输出中的 [文件 N]）、文件标题或完整路径；省略表示列出全部已打开文件。"
                        }
                    },
                    "additionalProperties": false
                }
            },
            {
                "name": "read_mindmap",
                "description": "读取 Minmap 中已打开的思维导图内容（应用自动保存的准实时快照，支持读取任意已打开标签页/导图文件）。默认读取当前标签页，默认返回 Markdown 层级大纲，包含节点标题、备注、标签、任务进度/负责人/截止日期、链接与图标；format=json 返回完整结构化数据（含节点 id，可用于写入工具）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "file": {
                            "type": "string",
                            "description": "要读取的导图文件：文件序号（从 1 开始）、文件标题、完整路径、current（当前标签页）或 all（全部已打开文件）；省略表示当前标签页。传 all 且不传 sheet 时读取所有文件的全部画布。"
                        },
                        "sheet": {
                            "type": "string",
                            "description": "限定画布：从 1 开始的序号或画布标题；省略表示所选文件的当前画布（file=all 时为全部画布）；传 all 读取所选文件的全部画布。"
                        },
                        "format": {
                            "type": "string",
                            "enum": ["markdown", "json"],
                            "description": "返回格式，默认 markdown（层级大纲），json 为结构化数据。"
                        }
                    },
                    "additionalProperties": false
                }
            },
            {
                "name": "search_topics",
                "description": "在已打开的思维导图中按关键词搜索节点，匹配标题、备注、链接、标签与任务负责人，返回节点 id、所属文件、路径、标签与备注摘要；支持跨所有已打开文件搜索。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "要搜索的关键词（必填，不区分大小写）" },
                        "file": {
                            "type": "string",
                            "description": "限定导图文件：文件序号、文件标题、完整路径、current（当前标签页）或 all（所有已打开文件）；省略表示当前标签页。"
                        },
                        "sheet": { "type": "string", "description": "限定画布：从 1 开始的序号或画布标题；省略表示所选文件的当前画布（file=all 时为全部画布）；传 all 搜索所选文件的全部画布" },
                        "limit": { "type": "number", "description": "最多返回条数，默认 20，范围 1-100" }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            },
            {
                "name": "set_view",
                "description": "在 Minmap 界面中定位并选中指定节点，方便用户查看（不修改文档内容，也无需开启可写权限，但需要 Minmap 正在运行）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "topic_id": { "type": "string", "description": "要定位的节点 id（优先）" },
                        "id": { "type": "string", "description": "同 topic_id，兼容别名" },
                        "title": { "type": "string", "description": "按标题查找要定位的节点（不区分大小写）" }
                    },
                    "additionalProperties": false
                }
            },
            {
                "name": "create_topic",
                "description": "（需用户在 Minmap 中开启可写权限）在指定父节点下创建子节点，返回新节点 id；可同时设置备注、链接、标签、图标、任务。未提供 parent_id 时创建在中心主题下。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "parent_id": { "type": "string", "description": "父节点 id；省略时创建在根节点（中心主题）下" },
                        "title": { "type": "string", "description": "新节点标题（必填）" },
                        "note": { "type": "string", "description": "备注" },
                        "href": { "type": "string", "description": "超链接" },
                        "labels": { "type": "array", "items": { "type": "string" }, "description": "标签数组" },
                        "icon": { "type": "string", "description": "节点图标（emoji）" },
                        "task": {
                            "type": ["object", "null"],
                            "description": "任务属性，如 {\"done\":false,\"progress\":40,\"assignee\":\"我\",\"due\":\"2026-12-31\"}"
                        }
                    },
                    "required": ["title"],
                    "additionalProperties": false
                }
            },
            {
                "name": "update_topic",
                "description": "（需用户在 Minmap 中开启可写权限）修改指定节点的标题、备注、链接、标签、图标、任务或样式。只传需要修改的字段；字符串传空字符串、labels 传 []、icon/href/note 传空可清除；task 传 null 移除任务，style 传 null 清除全部自定义样式。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "description": "要修改的节点 id（必填）" },
                        "title": { "type": "string", "description": "新标题" },
                        "note": { "type": "string", "description": "备注（传空字符串清除）" },
                        "href": { "type": "string", "description": "超链接（传空字符串清除）" },
                        "labels": { "type": "array", "items": { "type": "string" }, "description": "标签数组（传 [] 清除）" },
                        "icon": { "type": "string", "description": "图标 emoji（传空字符串清除）" },
                        "task": {
                            "type": ["object", "null"],
                            "description": "任务属性补丁：done/progress/assignee/due；传 null 移除任务"
                        },
                        "style": {
                            "type": ["object", "null"],
                            "description": "样式补丁：fill、color、bold、italic、fontSize、shape（rounded/rect/pill/underline）、fontFamily、branchColor；传 null 清除全部自定义样式"
                        }
                    },
                    "required": ["id"],
                    "additionalProperties": false
                }
            },
            {
                "name": "move_topic",
                "description": "（需用户在 Minmap 中开启可写权限）移动节点到目标节点之下（child，默认），或移到目标节点之前（before）/之后（after）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "description": "要移动的节点 id（必填）" },
                        "target_id": { "type": "string", "description": "目标节点 id（必填）" },
                        "position": {
                            "type": "string",
                            "enum": ["child", "before", "after"],
                            "description": "移动位置，默认 child（作为目标节点的子节点）"
                        }
                    },
                    "required": ["id", "target_id"],
                    "additionalProperties": false
                }
            },
            {
                "name": "delete_topic",
                "description": "（需用户在 Minmap 中开启可写权限）删除指定节点及其全部子节点（不能删除根节点）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "description": "要删除的节点 id（必填）" }
                    },
                    "required": ["id"],
                    "additionalProperties": false
                }
            },
            {
                "name": "create_outline",
                "description": "（需用户在 Minmap 中开启可写权限）用一段 Markdown 大纲文本批量创建子树（支持 #/##/### 标题与 - 列表层级），合并为单次撤销；未提供 parent_id 时挂在中心主题下。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "parent_id": { "type": "string", "description": "父节点 id；省略时创建在根节点（中心主题）下" },
                        "outline": { "type": "string", "description": "Markdown 大纲文本（必填），如 \"# 目标\\n## 关键结果\\n- 指标\"" },
                        "title": { "type": "string", "description": "多顶层条目时的汇总标题，默认「大纲」" }
                    },
                    "required": ["outline"],
                    "additionalProperties": false
                }
            },
            {
                "name": "apply_template",
                "description": "（需用户在 Minmap 中开启可写权限）按模板 id 新建一个画布并切换到该画布；可用模板 id 见 Minmap 的模板菜单，或先试常见 id（如 meeting、weekly、okr），失败时错误信息会列出全部可用 id。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "template_id": { "type": "string", "description": "模板 id（必填）" }
                    },
                    "required": ["template_id"],
                    "additionalProperties": false
                }
            }
        ]
    })
}

fn ok_response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn err_response(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
}

/// 工具执行上下文：读取来自本地快照，写入转发给应用侧执行
pub struct ToolContext<'a> {
    pub load: &'a dyn Fn() -> Result<LiveMap, String>,
    pub write: &'a dyn Fn(&str, &Value) -> Result<String, String>,
}

/// 处理单条 JSON-RPC 消息；通知类消息（无 id）返回 None
pub fn handle_message(msg: &Value, ctx: &ToolContext) -> Option<Value> {
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let id = msg.get("id").cloned();

    if method == "notifications/initialized" || method == "notifications/cancelled" {
        return None;
    }
    let id = id?;

    match method {
        "initialize" => {
            let requested = msg
                .pointer("/params/protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let version = if PROTOCOL_VERSIONS.contains(&requested) {
                requested
            } else {
                "2024-11-05"
            };
            Some(ok_response(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "minmap", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "Minmap 思维导图服务。读取工具：list_sheets（默认列出所有已打开的导图文件与画布）、read_mindmap（通过 file 参数可读取任意已打开文件，file=all 读取全部文件；读取 JSON 可拿到节点 id）、search_topics（通过 file 参数可跨文件搜索，file=all 搜索全部已打开文件）。界面定位工具：set_view（无需可写权限，需要 Minmap 正在运行）。写入工具：create_topic、update_topic、move_topic、delete_topic、create_outline、apply_template，写入默认关闭，需用户在 Minmap 右上角 MCP 面板中开启「允许 AI 修改导图」开关后才会生效。写入直接作用于 Minmap 当前活动标签页的文档。"
                }),
            ))
        }
        "ping" => Some(ok_response(id, json!({}))),
        "tools/list" => Some(ok_response(id, tools_list())),
        "tools/call" => {
            let name = msg
                .pointer("/params/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = msg
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = match name {
                "list_sheets" => (ctx.load)().and_then(|live| list_sheets_text(&live, &args)),
                "read_mindmap" => (ctx.load)().and_then(|live| read_mindmap_text(&live, &args)),
                "search_topics" => (ctx.load)().and_then(|live| search_topics_text(&live, &args)),
                other if WRITE_TOOLS.contains(&other) || UI_TOOLS.contains(&other) => (ctx.write)(other, &args),
                other => Err(format!(
                    "未知工具：{other}（可用工具：list_sheets、read_mindmap、search_topics、set_view、create_topic、update_topic、move_topic、delete_topic、create_outline、apply_template）"
                )),
            };
            Some(match result {
                Ok(text) => ok_response(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": text }],
                        "isError": false
                    }),
                ),
                Err(err) => ok_response(
                    id,
                    json!({
                        "content": [{ "type": "text", "text": format!("调用失败：{err}") }],
                        "isError": true
                    }),
                ),
            })
        }
        _ => Some(err_response(id, -32601, &format!("未知方法：{method}"))),
    }
}

/// 以 stdio 方式运行 MCP 服务：每行一条 JSON-RPC 消息
pub fn run_stdio() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let ctx = ToolContext {
        load: &load_live_map,
        write: &bridge_write,
    };
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Value>(trimmed);
        let response = match &parsed {
            Ok(msg) => handle_message(msg, &ctx),
            Err(e) => Some(err_response(Value::Null, -32700, &format!("JSON 解析失败：{e}"))),
        };
        if let (Ok(msg), Some(resp)) = (&parsed, &response) {
            if msg.get("id").is_some() {
                log_mcp_exchange(msg, resp);
            }
        }
        if let Some(resp) = response {
            if let Ok(text) = serde_json::to_string(&resp) {
                let _ = writeln!(out, "{text}");
                let _ = out.flush();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_live() -> LiveMap {
        let doc: MapDoc = serde_json::from_value(json!({
            "activeSheetId": "s1",
            "sheets": [
                {
                    "id": "s1",
                    "title": "画布 1",
                    "structure": "mindmap",
                    "root": {
                        "id": "r",
                        "title": "项目计划",
                        "children": [
                            {
                                "id": "c1",
                                "title": "需求",
                                "icon": "⭐",
                                "labels": ["重点", "紧急"],
                                "note": "第一行\n第二行",
                                "task": { "progress": 45, "assignee": "我", "due": "2026-01-10" },
                                "children": [{ "id": "c1a", "title": "调研", "task": { "done": true } }]
                            },
                            { "id": "c2", "title": "设计", "href": "https://example.com" }
                        ]
                    }
                },
                {
                    "id": "s2",
                    "title": "第二画布",
                    "structure": "org",
                    "root": { "id": "r2", "title": "组织架构" }
                }
            ]
        }))
        .unwrap();
        let file = OpenMap {
            doc,
            path: Some(r"C:\docs\plan.xmind".to_string()),
            file_label: "plan".to_string(),
            updated_ms: 1_766_900_000_000,
            is_current_tab: true,
        };
        LiveMap { files: vec![file] }
    }

    fn loader() -> Result<LiveMap, String> {
        Ok(sample_live())
    }

    fn test_writer(tool: &str, args: &Value) -> Result<String, String> {
        if args.get("fail").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Err("写入失败测试".to_string());
        }
        Ok(format!(
            "write-ok:{tool}:{}",
            args.get("title").and_then(|v| v.as_str()).unwrap_or("")
        ))
    }

    const LOAD_FN: fn() -> Result<LiveMap, String> = loader;
    const WRITE_FN: fn(&str, &Value) -> Result<String, String> = test_writer;

    fn test_ctx() -> ToolContext<'static> {
        ToolContext {
            load: &LOAD_FN,
            write: &WRITE_FN,
        }
    }

    #[test]
    fn protocol_initialize_and_tools_list() {
        let resp = handle_message(
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } }
            }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(resp["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(resp["result"]["serverInfo"]["name"], "minmap");
        assert!(resp["result"]["capabilities"]["tools"].is_object());

        let note = handle_message(
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            &test_ctx(),
        );
        assert!(note.is_none());

        let list = handle_message(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), &test_ctx()).unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(
            names,
            vec![
                "list_sheets",
                "read_mindmap",
                "search_topics",
                "set_view",
                "create_topic",
                "update_topic",
                "move_topic",
                "delete_topic",
                "create_outline",
                "apply_template"
            ]
        );

        let unknown = handle_message(&json!({ "jsonrpc": "2.0", "id": 3, "method": "foo/bar" }), &test_ctx()).unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn read_mindmap_markdown_and_json() {
        let resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "read_mindmap", "arguments": {} } }),
            &test_ctx(),
        )
        .unwrap();
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(resp["result"]["isError"], false);
        assert!(text.contains("# 思维导图：plan"));
        assert!(text.contains("项目计划"));
        assert!(text.contains("⭐ 需求 [标签: 重点, 紧急]"));
        assert!(text.contains("[任务: 进行中 45% · 负责人 @我 · 截止 2026-01-10]"));
        assert!(text.contains("> 备注：第一行"));
        assert!(text.contains("> 第二行"));
        assert!(text.contains("调研 [任务: 已完成]"));
        assert!(text.contains("[链接: https://example.com]"));

        let json_resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "read_mindmap", "arguments": { "format": "json" } } }),
            &test_ctx(),
        )
        .unwrap();
        let json_text = json_resp["result"]["content"][0]["text"].as_str().unwrap();
        let parsed: Value = serde_json::from_str(json_text).unwrap();
        assert_eq!(parsed["source"]["file"], "plan");
        assert_eq!(parsed["sheets"][0]["sheet"]["root"]["title"], "项目计划");
        assert_eq!(parsed["sheets"][0]["nodeCount"], 4);

        // 指定第二个画布 / all
        let second = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "read_mindmap", "arguments": { "sheet": "2" } } }),
            &test_ctx(),
        )
        .unwrap();
        let second_text = second["result"]["content"][0]["text"].as_str().unwrap();
        assert!(second_text.contains("组织架构"));
        assert!(!second_text.contains("项目计划"));

        let all = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "read_mindmap", "arguments": { "sheet": "all" } } }),
            &test_ctx(),
        )
        .unwrap();
        let all_text = all["result"]["content"][0]["text"].as_str().unwrap();
        assert!(all_text.contains("项目计划") && all_text.contains("组织架构"));

        let bad = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "read_mindmap", "arguments": { "sheet": "不存在" } } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(bad["result"]["isError"], true);
    }

    #[test]
    fn list_sheets_tool_and_unknown_tool() {
        let resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "list_sheets", "arguments": {} } }),
            &test_ctx(),
        )
        .unwrap();
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("画布（共 2 个，当前第 1 个）"));
        assert!(text.contains("1. 画布 1 · 结构 思维导图 · 4 个节点 · 当前画布"));
        assert!(text.contains("2. 第二画布 · 结构 组织结构图 · 1 个节点"));

        let unknown = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "other", "arguments": {} } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(unknown["result"]["isError"], true);
    }

    #[test]
    fn search_topics_matches_fields_and_limits() {
        let resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "search_topics", "arguments": { "query": "调研" } } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(resp["result"]["isError"], false);
        let text = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("[c1a]"));
        assert!(text.contains("项目计划 / 需求 / 调研"));
        assert!(text.contains("画布：画布 1"));

        // 匹配备注（跨行）与标签
        let note_resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "search_topics", "arguments": { "query": "第二行" } } }),
            &test_ctx(),
        )
        .unwrap();
        let note_text = note_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(note_text.contains("[c1]"));
        assert!(note_text.contains("备注：第一行 第二行"));

        let all = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "search_topics", "arguments": { "query": "架构", "sheet": "all" } } }),
            &test_ctx(),
        )
        .unwrap();
        let all_text = all["result"]["content"][0]["text"].as_str().unwrap();
        assert!(all_text.contains("[r2]"));
        assert!(all_text.contains("画布：第二画布"));

        let empty = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "search_topics", "arguments": { "query": "不存在关键词" } } }),
            &test_ctx(),
        )
        .unwrap();
        assert!(empty["result"]["content"][0]["text"].as_str().unwrap().contains("未找到匹配"));

        let missing = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": { "name": "search_topics", "arguments": {} } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(missing["result"]["isError"], true);
    }

    #[test]
    fn call_log_roundtrip_and_truncation() {
        let dir = std::env::temp_dir().join(format!("minmap-mcp-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for i in 0..(MAX_CALL_LOGS + 5) {
            append_call_log(&dir, "read_mindmap", i % 2 == 0, &format!("line1\nline2 {i}"));
        }
        let logs = load_call_logs(&dir);
        assert_eq!(logs.len(), MAX_CALL_LOGS);
        assert_eq!(logs[0].tool, "read_mindmap");
        assert!(logs[0].detail.starts_with("line1 line2"));
        assert!(!logs[0].detail.contains('\n'));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ui_tool_forwards_without_write_permission() {
        let resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "set_view", "arguments": { "title": "需求" } } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(resp["result"]["isError"], false);
        assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("write-ok:set_view"));

        for tool in ["create_outline", "apply_template"] {
            let resp = handle_message(
                &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": tool, "arguments": { "title": "x" } } }),
                &test_ctx(),
            )
            .unwrap();
            assert_eq!(resp["result"]["isError"], false);
            assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains(&format!("write-ok:{tool}")));
        }
    }

    #[test]
    fn read_tools_support_all_open_tabs() {
        let store = r#"{
            "draft": {
                "closed": false,
                "path": "C:/docs/a.xmind",
                "fileLabel": "计划A",
                "doc": {
                    "activeSheetId": "s1",
                    "sheets": [{ "id": "s1", "title": "A画布", "structure": "mindmap", "root": { "id": "ra", "title": "根A", "children": [{ "id": "c1", "title": "关键字" }] } }]
                },
                "activeTabId": "t2",
                "tabs": [
                    {
                        "id": "t1",
                        "path": "C:/docs/a.xmind",
                        "fileLabel": "计划A",
                        "doc": {
                            "activeSheetId": "s1",
                            "sheets": [{ "id": "s1", "title": "A画布", "structure": "mindmap", "root": { "id": "ra", "title": "根A", "children": [{ "id": "c1", "title": "关键字" }] } }]
                        }
                    },
                    {
                        "id": "t2",
                        "path": null,
                        "fileLabel": "未命名B",
                        "doc": {
                            "activeSheetId": "s2",
                            "sheets": [{ "id": "s2", "title": "B画布", "structure": "org", "root": { "id": "rb", "title": "根B" } }]
                        }
                    }
                ]
            }
        }"#;
        let live = parse_store(store, 123).unwrap();
        assert_eq!(live.files.len(), 2);
        assert_eq!(live.files[1].file_label, "未命名B");
        assert_eq!(live.files[0].file_label, "计划A");
        assert!(!live.files[0].is_current_tab);
        assert!(live.files[1].is_current_tab);
        let list_text = list_sheets_text(&live, &json!({})).unwrap();
        assert!(list_text.contains("已打开的导图文件（共 2 个，当前第 2 个）"));
        assert!(list_text.contains("[文件 1] 计划A"));
        assert!(list_text.contains("[文件 2] 未命名B（当前标签页）"));
        assert!(list_text.contains("A画布") && list_text.contains("B画布"));

        let filter_text = list_sheets_text(&live, &json!({ "file": "1" })).unwrap();
        assert!(filter_text.contains("[文件 1] 计划A"));
        assert!(!filter_text.contains("B画布"));

        // 默认只读当前标签页，传 file=all 读全部文件
        let current_text = read_mindmap_text(&live, &json!({})).unwrap();
        assert!(current_text.contains("根B") && !current_text.contains("根A"));

        let all_text = read_mindmap_text(&live, &json!({ "file": "all" })).unwrap();
        assert!(all_text.contains("文件 1：计划A"));
        assert!(all_text.contains("文件 2：未命名B（当前标签页）"));
        assert!(all_text.contains("根A") && all_text.contains("根B"));

        let by_title_text =
            read_mindmap_text(&live, &json!({ "file": "计划A", "format": "json" })).unwrap();
        let by_title_json: Value = serde_json::from_str(&by_title_text).unwrap();
        assert_eq!(by_title_json["source"]["file"], "计划A");
        assert_eq!(by_title_json["sheets"][0]["sheet"]["root"]["title"], "根A");

        let all_json_text =
            read_mindmap_text(&live, &json!({ "file": "all", "format": "json" })).unwrap();
        let all_json_val: Value = serde_json::from_str(&all_json_text).unwrap();
        assert_eq!(all_json_val["files"].as_array().unwrap().len(), 2);
        assert_eq!(all_json_val["files"][0]["file"], "计划A");
        assert_eq!(all_json_val["files"][1]["current"], true);

        // 跨文件搜索
        let search_text = search_topics_text(&live, &json!({ "query": "关键字", "file": "all" })).unwrap();
        assert!(search_text.contains("[c1]"));
        assert!(search_text.contains("文件：计划A · 画布：A画布"));

        let search_current = search_topics_text(&live, &json!({ "query": "关键字" })).unwrap();
        assert!(search_current.contains("未找到匹配"));
    }

    #[test]
    fn parse_store_requires_open_doc() {
        let closed = r#"{"recent":[],"draft":{"closed":true,"doc":{"sheets":[],"activeSheetId":""}}}"#;
        assert!(parse_store(closed, 0).is_err());
        assert!(parse_store(r#"{"recent":[]}"#, 0).is_err());

        let open = r#"{
            "recent": [],
            "draft": {
                "closed": false,
                "path": "C:/docs/demo.xmind",
                "fileLabel": "demo",
                "doc": {
                    "activeSheetId": "s1",
                    "sheets": [{ "id": "s1", "title": "画布 1", "structure": "logical-right", "root": { "id": "r", "title": "中心主题" } }]
                }
            }
        }"#;
        let live = parse_store(open, 123).unwrap();
        assert_eq!(live.files.len(), 1);
        assert!(live.files[0].is_current_tab);
        assert_eq!(live.files[0].file_label, "demo");
        assert_eq!(live.files[0].path.as_deref(), Some("C:/docs/demo.xmind"));
        assert_eq!(live.files[0].doc.sheets.len(), 1);
    }

    #[test]
    fn write_tools_dispatch_and_settings() {
        let resp = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "create_topic", "arguments": { "title": "新节点" } } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(resp["result"]["isError"], false);
        assert!(resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("write-ok:create_topic:新节点"));

        let fail = handle_message(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "update_topic", "arguments": { "id": "x", "fail": true } } }),
            &test_ctx(),
        )
        .unwrap();
        assert_eq!(fail["result"]["isError"], true);
        assert!(fail["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("写入失败测试"));

        let dir = std::env::temp_dir().join(format!("minmap-mcp-settings-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!McpSettings::load(&dir).allow_write);
        McpSettings { allow_write: true }.save(&dir).unwrap();
        assert!(McpSettings::load(&dir).allow_write);
        McpSettings { allow_write: false }.save(&dir).unwrap();
        assert!(!McpSettings::load(&dir).allow_write);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
