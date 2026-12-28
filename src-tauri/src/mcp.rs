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

/// 当前打开的思维导图快照
pub struct LiveMap {
    pub doc: MapDoc,
    pub path: Option<String>,
    pub file_label: String,
    pub updated_ms: u64,
}

const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SETTINGS_FILE: &str = "mcp-settings.json";
const BRIDGE_FILE: &str = "mcp-bridge.json";
const WRITE_TOOLS: [&str; 4] = ["create_topic", "update_topic", "delete_topic", "move_topic"];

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

/// 应用侧 MCP 桥接状态：回环 HTTP 端口、访问令牌、写入开关与前端响应通道
pub struct McpState {
    pub token: String,
    pub allow_write: AtomicBool,
    pub pending: Mutex<HashMap<String, mpsc::Sender<Value>>>,
}


/// 定位 Minmap 本地数据目录（与 Tauri app_data_dir 保持一致）
pub fn data_dir() -> Option<PathBuf> {
    if let Some(v) = std::env::var_os("MIND_XMIND_USER_DATA") {
        if !v.is_empty() {
            return Some(PathBuf::from(v));
        }
    }
    if let Some(v) = std::env::var_os("MINMAP_MCP_DATA_DIR") {
        if !v.is_empty() {
            return Some(PathBuf::from(v));
        }
    }
    let base = if cfg!(target_os = "windows") {
        let appdata = std::env::var_os("APPDATA")?;
        PathBuf::from(appdata).join("com.xmindeditor.desktop")
    } else if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME")?;
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.xmindeditor.desktop")
    } else {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))?;
        base.join("com.xmindeditor.desktop")
    };
    Some(if cfg!(debug_assertions) {
        base.join("debug")
    } else {
        base
    })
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
    std::fs::write(
        dir.join(BRIDGE_FILE),
        serde_json::to_string_pretty(&info).unwrap_or_default(),
    )
    .map_err(|e| format!("写入 MCP 服务信息失败：{e}"))?;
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
    if !state.allow_write.load(Ordering::SeqCst) {
        write_http_response(
            &mut stream,
            200,
            "OK",
            &json!({"ok": false, "error": "可写权限未开启：请在 Minmap 右上角点击 MCP 图标，打开「允许 AI 修改导图」开关后重试。"})
                .to_string(),
        );
        return Ok(());
    }
    let tool = req.get("tool").and_then(|v| v.as_str()).unwrap_or("").to_string();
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
    if !WRITE_TOOLS.contains(&tool) {
        return Err(format!("未知写入工具：{tool}"));
    }
    let dir = data_dir().ok_or_else(|| "无法定位 Minmap 数据目录".to_string())?;
    if !McpSettings::load(&dir).allow_write {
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

fn parse_store(raw: &str, updated_ms: u64) -> Result<LiveMap, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| format!("解析 Minmap 本地数据失败：{e}"))?;
    let draft = v.get("draft").filter(|d| !d.is_null());
    let Some(draft) = draft else {
        return Err("Minmap 当前没有打开的思维导图，请先在应用中打开或新建一个导图。".to_string());
    };
    if draft.get("closed").and_then(|x| x.as_bool()).unwrap_or(false) {
        return Err("Minmap 当前没有打开的思维导图，请先在应用中打开或新建一个导图。".to_string());
    }
    let doc_val = draft
        .get("doc")
        .filter(|d| !d.is_null())
        .ok_or_else(|| "Minmap 当前没有可读取的文档内容".to_string())?;
    let doc: MapDoc = serde_json::from_value(doc_val.clone()).map_err(|e| format!("解析思维导图内容失败：{e}"))?;
    if doc.sheets.is_empty() {
        return Err("当前思维导图为空（没有画布）".to_string());
    }
    let path = draft
        .get("path")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let file_label = draft
        .get("fileLabel")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| path.as_ref().and_then(|p| std::path::Path::new(p).file_stem().map(|s| s.to_string_lossy().to_string())))
        .unwrap_or_else(|| "未命名".to_string());
    Ok(LiveMap {
        doc,
        path,
        file_label,
        updated_ms,
    })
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

fn active_sheet_index(live: &LiveMap) -> usize {
    live.doc
        .sheets
        .iter()
        .position(|s| s.id == live.doc.active_sheet_id)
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

fn select_sheets<'a>(live: &'a LiveMap, arg: Option<&Value>) -> Result<Vec<(usize, &'a Sheet)>, String> {
    let sheets = &live.doc.sheets;
    if sheets.is_empty() {
        return Err("当前思维导图没有画布".to_string());
    }
    let active = active_sheet_index(live);
    let Some(arg) = arg else {
        return Ok(vec![(active, &sheets[active])]);
    };
    if arg.is_null() {
        return Ok(vec![(active, &sheets[active])]);
    }
    if let Some(n) = arg.as_u64() {
        if n >= 1 && (n as usize) <= sheets.len() {
            return Ok(vec![(n as usize - 1, &sheets[n as usize - 1])]);
        }
        return Err(format!("画布序号 {n} 超出范围（共 {} 个画布）", sheets.len()));
    }
    if let Some(s) = arg.as_str() {
        let t = s.trim();
        if t.is_empty() || t == "current" || t == "当前" {
            return Ok(vec![(active, &sheets[active])]);
        }
        if t == "all" || t == "全部" {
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

fn list_sheets_text(live: &LiveMap) -> String {
    let active = active_sheet_index(live);
    let file = live
        .path
        .clone()
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "未保存到文件".to_string());
    let mut out = String::new();
    out.push_str(&format!("思维导图：{}\n", live.file_label));
    out.push_str(&format!("文件：{file}\n"));
    out.push_str(&format!("更新时间：{}\n", iso_time(live.updated_ms)));
    out.push_str(&format!(
        "画布（共 {} 个，当前第 {} 个）：\n",
        live.doc.sheets.len(),
        active + 1
    ));
    for (i, s) in live.doc.sheets.iter().enumerate() {
        out.push_str(&format!(
            "{}. {} · 结构 {} · {} 个节点{}\n",
            i + 1,
            s.title,
            structure_label(&s.structure),
            count_nodes(&s.root),
            if i == active { " · 当前画布" } else { "" }
        ));
    }
    out
}

fn read_mindmap_text(live: &LiveMap, args: &Value) -> Result<String, String> {
    let format = args
        .get("format")
        .and_then(|v| v.as_str())
        .unwrap_or("markdown")
        .trim()
        .to_lowercase();
    let selected = select_sheets(live, args.get("sheet"))?;
    let active = active_sheet_index(live);

    if format == "json" {
        let list: Vec<Value> = selected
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
                "file": live.file_label,
                "path": live.path,
                "updatedAt": iso_time(live.updated_ms),
            },
            "activeSheetIndex": active + 1,
            "sheets": list,
        });
        return serde_json::to_string_pretty(&payload).map_err(|e| e.to_string());
    }

    if !format.is_empty() && format != "markdown" && format != "md" {
        return Err("format 仅支持 markdown 或 json".to_string());
    }

    let file = live
        .path
        .clone()
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "未保存到文件".to_string());
    let mut out = String::new();
    out.push_str(&format!("# 思维导图：{}\n\n", live.file_label));
    out.push_str(&format!("- 文件：{file}\n"));
    out.push_str(&format!("- 更新时间：{}\n", iso_time(live.updated_ms)));
    out.push_str(&format!(
        "- 画布：{} 个（当前第 {} 个）\n\n",
        live.doc.sheets.len(),
        active + 1
    ));
    let multi = selected.len() > 1;
    for (i, s) in &selected {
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
    Ok(out.trim_end().to_string() + "\n")
}

fn tools_list() -> Value {
    json!({
        "tools": [
            {
                "name": "list_sheets",
                "description": "列出 Minmap 当前思维导图中的所有画布（标题、结构、节点数量与当前画布），不返回具体节点内容。",
                "inputSchema": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }
            },
            {
                "name": "read_mindmap",
                "description": "读取 Minmap 当前打开的思维导图内容（应用自动保存的准实时快照）。默认返回 Markdown 层级大纲，包含节点标题、备注、标签、任务进度/负责人/截止日期、链接与图标；format=json 返回完整结构化数据（含节点 id，可用于写入工具）。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "sheet": {
                            "type": "string",
                            "description": "要读取的画布：从 1 开始的序号或画布标题；省略或留空表示当前画布；传 all 读取全部画布。"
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
                    "instructions": "Minmap 思维导图服务。读取工具：list_sheets、read_mindmap（读取 JSON 可拿到节点 id）。写入工具：create_topic、update_topic、move_topic、delete_topic，写入默认关闭，需用户在 Minmap 右上角 MCP 面板中开启「允许 AI 修改导图」开关后才会生效。写入直接作用于 Minmap 当前打开的文档。"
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
                "list_sheets" => (ctx.load)().map(|live| list_sheets_text(&live)),
                "read_mindmap" => (ctx.load)().and_then(|live| read_mindmap_text(&live, &args)),
                other if WRITE_TOOLS.contains(&other) => (ctx.write)(other, &args),
                other => Err(format!(
                    "未知工具：{other}（可用工具：list_sheets、read_mindmap、create_topic、update_topic、move_topic、delete_topic）"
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
        let response = match serde_json::from_str::<Value>(trimmed) {
            Ok(msg) => handle_message(&msg, &ctx),
            Err(e) => Some(err_response(Value::Null, -32700, &format!("JSON 解析失败：{e}"))),
        };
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
        LiveMap {
            doc,
            path: Some(r"C:\docs\plan.xmind".to_string()),
            file_label: "plan".to_string(),
            updated_ms: 1_766_900_000_000,
        }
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
            vec!["list_sheets", "read_mindmap", "create_topic", "update_topic", "move_topic", "delete_topic"]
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
        assert_eq!(live.file_label, "demo");
        assert_eq!(live.path.as_deref(), Some("C:/docs/demo.xmind"));
        assert_eq!(live.doc.sheets.len(), 1);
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
