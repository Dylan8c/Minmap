use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

// ---------------- 数据模型（与前端 MapDoc 结构一致，camelCase） ----------------

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicStyle {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_color: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub children: Vec<Topic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collapsed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub labels: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<TopicStyle>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset_y: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Relationship {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Boundary {
    pub id: String,
    pub topic_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub topic_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

fn default_structure() -> String {
    "logical-right".to_string()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default = "default_structure")]
    pub structure: String,
    pub root: Topic,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edge_style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relationships: Option<Vec<Relationship>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boundaries: Option<Vec<Boundary>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summaries: Option<Vec<Summary>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MapDoc {
    pub sheets: Vec<Sheet>,
    #[serde(default)]
    pub active_sheet_id: String,
}

// ---------------- 结构映射 ----------------

pub fn structure_from_class(cls: &str) -> &'static str {
    let s = cls.to_lowercase();
    if s.contains("logic.left") {
        "logical-left"
    } else if s.contains("org-chart") {
        "org"
    } else if s.contains("map") || s.contains("balanced") {
        "mindmap"
    } else {
        "logical-right"
    }
}

pub fn structure_to_class(mode: &str) -> &'static str {
    match mode {
        "logical-left" => "org.xmind.ui.logic.left",
        "mindmap" => "org.xmind.ui.map.unbalanced",
        "org" => "org.xmind.ui.org-chart.down",
        _ => "org.xmind.ui.logic.right",
    }
}

// ---------------- 样式解析 ----------------

fn apply_style_prop(st: &mut TopicStyle, key: &str, val: &str) -> bool {
    let val = val.trim();
    if val.is_empty() {
        return false;
    }
    match key {
        "svg:fill" => {
            st.fill = Some(val.to_string());
            true
        }
        "fo:color" => {
            st.color = Some(val.to_string());
            true
        }
        "fo:font-weight" if val == "bold" || val == "700" || val == "800" => {
            st.bold = Some(true);
            true
        }
        "fo:font-style" if val == "italic" => {
            st.italic = Some(true);
            true
        }
        "fo:font-size" => {
            let num: String = val.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
            if let Ok(pt) = num.parse::<f32>() {
                if pt > 0.0 {
                    st.font_size = Some((pt * 1.333).round() as i32);
                    return true;
                }
            }
            false
        }
        "minmap:shape" => {
            st.shape = Some(val.to_string());
            true
        }
        "minmap:branchColor" => {
            st.branch_color = Some(val.to_string());
            true
        }
        _ => false,
    }
}

fn parse_style_pairs<'a>(pairs: impl Iterator<Item = (&'a str, &'a str)>) -> Option<TopicStyle> {
    let mut st = TopicStyle::default();
    let mut any = false;
    for (k, v) in pairs {
        if apply_style_prop(&mut st, k, v) {
            any = true;
        }
    }
    if any {
        Some(st)
    } else {
        None
    }
}

// ---------------- 新版 content.json 解析 ----------------

pub fn parse_content_json(raw: &str) -> Result<Vec<Sheet>, String> {
    let v: Value = serde_json::from_str(raw).map_err(|e| format!("解析 content.json 失败：{e}"))?;
    let list: Vec<Value> = if let Some(arr) = v.as_array() {
        arr.clone()
    } else if let Some(arr) = v.get("sheets").and_then(|x| x.as_array()) {
        arr.clone()
    } else {
        vec![]
    };
    let mut sheets = Vec::new();
    for (i, s) in list.iter().enumerate() {
        let Some(root_v) = s.get("rootTopic") else { continue };
        let id = s
            .get("id")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let title = s
            .get("title")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string())
            .unwrap_or_else(|| format!("画布 {}", i + 1));
        let cls = s
            .get("structureClass")
            .and_then(|x| x.as_str())
            .or_else(|| root_v.get("structureClass").and_then(|x| x.as_str()))
            .unwrap_or("");
        let edge_style = s
            .get("minmap:edgeStyle")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string());
        let relationships = s
            .get("minmap:relationships")
            .and_then(|x| serde_json::from_value::<Vec<Relationship>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        let boundaries = s
            .get("minmap:boundaries")
            .and_then(|x| serde_json::from_value::<Vec<Boundary>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        let summaries = s
            .get("minmap:summaries")
            .and_then(|x| serde_json::from_value::<Vec<Summary>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        sheets.push(Sheet {
            id,
            title,
            structure: structure_from_class(cls).to_string(),
            root: parse_json_topic(root_v),
            edge_style,
            relationships,
            boundaries,
            summaries,
        });
    }
    Ok(sheets)
}

fn parse_json_topic(v: &Value) -> Topic {
    let id = v
        .get("id")
        .and_then(|x| x.as_str())
        .map(|x| x.to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let title = match v.get("title") {
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                "未命名主题".to_string()
            } else {
                t.to_string()
            }
        }
        _ => "未命名主题".to_string(),
    };
    let attached: Vec<Value> = match v.get("children") {
        Some(Value::Array(a)) => a.clone(),
        Some(Value::Object(o)) => o
            .get("attached")
            .and_then(|x| x.as_array())
            .cloned()
            .unwrap_or_default(),
        _ => vec![],
    };
    let children = attached.iter().map(parse_json_topic).collect();
    let collapsed = v.get("branch").and_then(|x| x.as_str()) == Some("folded");
    let note = v
        .pointer("/notes/plain/content")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    let href = v
        .get("href")
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let labels = v
        .get("labels")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|l| l.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect::<Vec<String>>()
        })
        .filter(|v| !v.is_empty());
    let offset_x = v
        .get("minmap:offsetX")
        .and_then(|x| x.as_f64())
        .filter(|n| n.is_finite() && *n != 0.0);
    let offset_y = v
        .get("minmap:offsetY")
        .and_then(|x| x.as_f64())
        .filter(|n| n.is_finite() && *n != 0.0);
    let icon = v
        .get("icon")
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let style = v
        .pointer("/style/properties")
        .and_then(|p| p.as_object())
        .and_then(|m| {
            parse_style_pairs(
                m.iter()
                    .map(|(k, val)| (k.as_str(), val.as_str().unwrap_or(""))),
            )
        });
    Topic {
        id,
        title,
        children,
        collapsed: if collapsed { Some(true) } else { None },
        note,
        href,
        labels,
        icon,
        style,
        offset_x,
        offset_y,
    }
}

// ---------------- 旧版 XMind 8 content.xml 解析 ----------------

#[derive(Default, Debug)]
struct XmlNode {
    name: String,
    attrs: HashMap<String, String>,
    text: String,
    children: Vec<XmlNode>,
}

fn parse_xml_dom(raw: &str) -> Result<XmlNode, String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(raw);
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;

    let build = |e: &quick_xml::events::BytesStart| -> XmlNode {
        let name = String::from_utf8_lossy(e.name().as_ref()).to_string();
        let mut attrs = HashMap::new();
        for attr in e.attributes().flatten() {
            let key = String::from_utf8_lossy(attr.key.as_ref()).to_string();
            let val = attr
                .unescape_value()
                .map(|v| v.into_owned())
                .unwrap_or_default();
            attrs.insert(key, val);
        }
        XmlNode {
            name,
            attrs,
            text: String::new(),
            children: Vec::new(),
        }
    };

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => stack.push(build(&e)),
            Ok(Event::Empty(e)) => {
                let node = build(&e);
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else {
                    root = Some(node);
                }
            }
            Ok(Event::Text(e)) => {
                if let Some(cur) = stack.last_mut() {
                    if let Ok(t) = e.unescape() {
                        cur.text.push_str(&t);
                    }
                }
            }
            Ok(Event::CData(e)) => {
                if let Some(cur) = stack.last_mut() {
                    cur.text.push_str(&String::from_utf8_lossy(e.as_ref()));
                }
            }
            Ok(Event::End(_)) => {
                if let Some(node) = stack.pop() {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(node);
                    } else {
                        root = Some(node);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => return Err(format!("解析 content.xml 失败：{e}")),
        }
    }
    root.ok_or_else(|| "content.xml 为空".to_string())
}

fn xml_child<'a>(node: &'a XmlNode, tag: &str) -> Option<&'a XmlNode> {
    node.children.iter().find(|c| c.name == tag)
}

fn xml_children<'a>(node: &'a XmlNode, tag: &str) -> Vec<&'a XmlNode> {
    node.children.iter().filter(|c| c.name == tag).collect()
}

fn collect_sheets<'a>(node: &'a XmlNode, out: &mut Vec<&'a XmlNode>) {
    for c in &node.children {
        if c.name == "sheet" {
            out.push(c);
        }
        collect_sheets(c, out);
    }
}

fn parse_xml_topic(el: &XmlNode) -> Topic {
    let id = el
        .attrs
        .get("id")
        .cloned()
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let title = xml_child(el, "title")
        .map(|t| t.text.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未命名主题".to_string());
    let mut children = Vec::new();
    if let Some(ch) = xml_child(el, "children") {
        for group in xml_children(ch, "topics") {
            let kind = group.attrs.get("type").map(|s| s.as_str()).unwrap_or("attached");
            if kind != "attached" {
                continue;
            }
            for t in xml_children(group, "topic") {
                children.push(parse_xml_topic(t));
            }
        }
    }
    let collapsed = el.attrs.get("branch").map(|s| s.as_str()) == Some("folded");
    let note = xml_child(el, "notes")
        .and_then(|n| xml_child(n, "plain"))
        .map(|p| p.text.trim().to_string())
        .filter(|s| !s.is_empty());
    let href = el
        .attrs
        .get("xlink:href")
        .or_else(|| el.attrs.get("href"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let labels = xml_child(el, "labels")
        .map(|ls| {
            xml_children(ls, "label")
                .iter()
                .map(|l| l.text.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<String>>()
        })
        .filter(|v| !v.is_empty());
    let style = xml_child(el, "style")
        .and_then(|st| xml_child(st, "properties"))
        .and_then(|props| {
            let owned: Vec<(String, String)> = props
                .children
                .iter()
                .filter_map(|p| {
                    if p.name == "property" {
                        let key = p.attrs.get("name")?.clone();
                        let val = p
                            .attrs
                            .get("value")
                            .cloned()
                            .unwrap_or_else(|| p.text.trim().to_string());
                        Some((key, val))
                    } else {
                        let val = p
                            .attrs
                            .get("value")
                            .cloned()
                            .unwrap_or_else(|| p.text.trim().to_string());
                        Some((p.name.clone(), val))
                    }
                })
                .collect();
            parse_style_pairs(owned.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        });
    Topic {
        id,
        title,
        children,
        collapsed: if collapsed { Some(true) } else { None },
        note,
        href,
        labels,
        icon: None,
        style,
        offset_x: None,
        offset_y: None,
    }
}

pub fn parse_content_xml(raw: &str) -> Result<Vec<Sheet>, String> {
    let root = parse_xml_dom(raw)?;
    let mut sheet_nodes = Vec::new();
    collect_sheets(&root, &mut sheet_nodes);
    let mut sheets = Vec::new();
    for (i, s) in sheet_nodes.iter().enumerate() {
        let Some(root_topic) = xml_child(s, "topic") else { continue };
        let structure = structure_from_class(
            root_topic
                .attrs
                .get("structure-class")
                .map(|x| x.as_str())
                .unwrap_or(""),
        );
        let title = xml_child(s, "title")
            .map(|t| t.text.trim().to_string())
            .filter(|t| !t.is_empty())
            .or_else(|| s.attrs.get("title").cloned())
            .unwrap_or_else(|| format!("画布 {}", i + 1));
        let id = s
            .attrs
            .get("id")
            .cloned()
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        sheets.push(Sheet {
            id,
            title,
            structure: structure.to_string(),
            root: parse_xml_topic(root_topic),
            edge_style: None,
            relationships: None,
            boundaries: None,
            summaries: None,
        });
    }
    Ok(sheets)
}

// ---------------- ZIP 读取 ----------------

pub fn read_xmind(path: &Path) -> Result<MapDoc, String> {
    let file = File::open(path).map_err(|e| format!("无法打开文件：{e}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|_| "不是有效的 XMind 文件（ZIP 结构无法识别）".to_string())?;
    let mut content_json: Option<String> = None;
    let mut content_xml: Option<String> = None;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败：{e}"))?;
        let name = entry.name().to_string();
        if name == "content.json" || name == "content.xml" {
            let mut text = String::new();
            entry
                .read_to_string(&mut text)
                .map_err(|e| format!("读取 {name} 失败：{e}"))?;
            if name == "content.json" {
                content_json = Some(text);
            } else {
                content_xml = Some(text);
            }
        }
    }
    let sheets = if let Some(j) = content_json {
        parse_content_json(&j)?
    } else if let Some(x) = content_xml {
        parse_content_xml(&x)?
    } else {
        return Err("XMind 文件中未找到 content.json 或 content.xml".to_string());
    };
    if sheets.is_empty() {
        return Err("XMind 文件中没有可用的画布内容".to_string());
    }
    let active_sheet_id = sheets[0].id.clone();
    Ok(MapDoc {
        sheets,
        active_sheet_id,
    })
}

// ---------------- 序列化 ----------------

fn topic_to_json(t: &Topic, root_structure: Option<&str>) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("id".to_string(), json!(t.id));
    obj.insert("class".to_string(), json!("topic"));
    obj.insert("title".to_string(), json!(t.title));
    if let Some(st) = root_structure {
        obj.insert("structureClass".to_string(), json!(structure_to_class(st)));
    }
    if t.collapsed == Some(true) {
        obj.insert("branch".to_string(), json!("folded"));
    }
    if !t.children.is_empty() {
        let attached: Vec<Value> = t
            .children
            .iter()
            .map(|c| topic_to_json(c, None))
            .collect();
        obj.insert("children".to_string(), json!({ "attached": attached }));
    }
    if let Some(note) = &t.note {
        if !note.trim().is_empty() {
            obj.insert("notes".to_string(), json!({ "plain": { "content": note } }));
        }
    }
    if let Some(href) = &t.href {
        if !href.trim().is_empty() {
            obj.insert("href".to_string(), json!(href.trim()));
        }
    }
    if let Some(labels) = &t.labels {
        let clean: Vec<&String> = labels.iter().filter(|l| !l.trim().is_empty()).collect();
        if !clean.is_empty() {
            obj.insert("labels".to_string(), json!(clean));
        }
    }
    if let Some(icon) = &t.icon {
        if !icon.trim().is_empty() {
            // 自定义字段：XMind 会忽略未知字段，本应用重新打开时可原样恢复图标
            obj.insert("icon".to_string(), json!(icon));
        }
    }
    if let Some(ox) = t.offset_x {
        if ox != 0.0 {
            obj.insert("minmap:offsetX".to_string(), json!(ox));
        }
    }
    if let Some(oy) = t.offset_y {
        if oy != 0.0 {
            obj.insert("minmap:offsetY".to_string(), json!(oy));
        }
    }
    if let Some(style) = &t.style {
        let mut props = serde_json::Map::new();
        if let Some(f) = &style.fill {
            props.insert("svg:fill".to_string(), json!(f));
        }
        if let Some(c) = &style.color {
            props.insert("fo:color".to_string(), json!(c));
        }
        if style.bold == Some(true) {
            props.insert("fo:font-weight".to_string(), json!("bold"));
        }
        if style.italic == Some(true) {
            props.insert("fo:font-style".to_string(), json!("italic"));
        }
        if let Some(fs) = style.font_size {
            let pt = ((fs as f32 / 1.333) * 10.0).round() / 10.0;
            props.insert("fo:font-size".to_string(), json!(format!("{pt}pt")));
        }
        if let Some(shape) = &style.shape {
            props.insert("minmap:shape".to_string(), json!(shape));
        }
        if let Some(bc) = &style.branch_color {
            props.insert("minmap:branchColor".to_string(), json!(bc));
        }
        if !props.is_empty() {
            obj.insert(
                "style".to_string(),
                json!({
                    "id": Uuid::new_v4().to_string(),
                    "type": "topic",
                    "properties": props,
                }),
            );
        }
    }
    Value::Object(obj)
}

pub fn serialize_xmind(doc: &MapDoc) -> Result<HashMap<String, Vec<u8>>, String> {
    let sheets_json: Vec<Value> = doc
        .sheets
        .iter()
        .map(|s| {
            let mut obj = serde_json::Map::new();
            obj.insert("id".to_string(), json!(s.id));
            obj.insert("class".to_string(), json!("sheet"));
            obj.insert("title".to_string(), json!(s.title));
            obj.insert(
                "structureClass".to_string(),
                json!(structure_to_class(&s.structure)),
            );
            obj.insert(
                "rootTopic".to_string(),
                topic_to_json(&s.root, Some(&s.structure)),
            );
            if let Some(es) = &s.edge_style {
                if !es.is_empty() {
                    obj.insert("minmap:edgeStyle".to_string(), json!(es));
                }
            }
            if let Some(rels) = &s.relationships {
                if !rels.is_empty() {
                    obj.insert("minmap:relationships".to_string(), json!(rels));
                }
            }
            if let Some(bs) = &s.boundaries {
                if !bs.is_empty() {
                    obj.insert("minmap:boundaries".to_string(), json!(bs));
                }
            }
            if let Some(ss) = &s.summaries {
                if !ss.is_empty() {
                    obj.insert("minmap:summaries".to_string(), json!(ss));
                }
            }
            Value::Object(obj)
        })
        .collect();
    let content = serde_json::to_string_pretty(&sheets_json)
        .map_err(|e| format!("序列化 content.json 失败：{e}"))?;
    let metadata = serde_json::to_string_pretty(&json!({
        "creator": { "name": "Minmap", "version": "0.1.0" },
        "activeSheetId": doc.active_sheet_id,
    }))
    .map_err(|e| e.to_string())?;
    let manifest = serde_json::to_string_pretty(&json!({
        "file-entries": { "content.json": {}, "metadata.json": {} }
    }))
    .map_err(|e| e.to_string())?;

    let mut entries: HashMap<String, Vec<u8>> = HashMap::new();
    entries.insert("content.json".to_string(), content.into_bytes());
    entries.insert("metadata.json".to_string(), metadata.into_bytes());
    entries.insert("manifest.json".to_string(), manifest.into_bytes());
    Ok(entries)
}

pub fn write_xmind(path: &Path, doc: &MapDoc) -> Result<(), String> {
    let entries = serialize_xmind(doc)?;
    let mut buf = Cursor::new(Vec::<u8>::new());
    {
        let mut writer = zip::ZipWriter::new(&mut buf);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        let mut names: Vec<&String> = entries.keys().collect();
        names.sort();
        for name in names {
            let data = &entries[name];
            writer
                .start_file(name.as_str(), options)
                .map_err(|e| format!("写入 ZIP 失败：{e}"))?;
            writer
                .write_all(data)
                .map_err(|e| format!("写入 ZIP 失败：{e}"))?;
        }
        writer.finish().map_err(|e| format!("写入 ZIP 失败：{e}"))?;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(path, buf.into_inner()).map_err(|e| format!("保存文件失败：{e}"))
}

// ---------------- 单元测试 ----------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_json_and_roundtrip() {
        let raw = r##"[
          {
            "id": "s1", "class": "sheet", "title": "产品规划",
            "structureClass": "org.xmind.ui.logic.right",
            "rootTopic": {
              "id": "root", "title": "中心主题",
              "children": { "attached": [
                { "id": "a", "title": "分支一", "branch": "folded",
                  "notes": { "plain": { "content": "备注内容" } },
                  "style": { "properties": { "svg:fill": "#10b981", "fo:font-weight": "bold", "fo:font-size": "14pt" } },
                  "children": { "attached": [ { "id": "a1", "title": "子节点" } ] } },
                { "id": "b", "title": "分支二" }
              ] }
            }
          }
        ]"##;
        let sheets = parse_content_json(raw).unwrap();
        assert_eq!(sheets.len(), 1);
        assert_eq!(sheets[0].title, "产品规划");
        assert_eq!(sheets[0].structure, "logical-right");
        let root = &sheets[0].root;
        assert_eq!(root.children.len(), 2);
        let a = &root.children[0];
        assert_eq!(a.collapsed, Some(true));
        assert_eq!(a.note.as_deref(), Some("备注内容"));
        let st = a.style.as_ref().unwrap();
        assert_eq!(st.fill.as_deref(), Some("#10b981"));
        assert_eq!(st.bold, Some(true));
        assert_eq!(st.font_size, Some(19));
        assert_eq!(a.children[0].title, "子节点");

        let doc = MapDoc { sheets: sheets.clone(), active_sheet_id: "s1".into() };
        let entries = serialize_xmind(&doc).unwrap();
        let content = String::from_utf8(entries["content.json"].clone()).unwrap();
        let reparsed = parse_content_json(&content).unwrap();
        assert_eq!(reparsed.len(), 1);
        assert_eq!(reparsed[0].root.title, "中心主题");
        assert_eq!(reparsed[0].root.children[0].children[0].title, "子节点");
        assert_eq!(reparsed[0].root.children[0].collapsed, Some(true));
        assert!(content.contains("\"branch\": \"folded\""));
        assert!(content.contains("org.xmind.ui.logic.right"));
        assert!(entries.contains_key("metadata.json"));
        assert!(entries.contains_key("manifest.json"));
    }

    #[test]
    fn parse_xmind8_xml() {
        let raw = r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" version="2.0">
  <sheet id="sheet-8" theme="0d">
    <topic id="t0" structure-class="org.xmind.ui.org-chart.down">
      <title>中心主题</title>
      <children>
        <topics type="attached">
          <topic id="t1" branch="folded">
            <title>研发</title>
            <children><topics type="attached"><topic id="t1a"><title>前端</title></topic></topics></children>
          </topic>
          <topic id="t2"><title>设计 &amp; 体验</title></topic>
        </topics>
      </children>
    </topic>
    <title>画布 1</title>
  </sheet>
</xmap-content>"#;
        let sheets = parse_content_xml(raw).unwrap();
        assert_eq!(sheets.len(), 1);
        assert_eq!(sheets[0].title, "画布 1");
        assert_eq!(sheets[0].structure, "org");
        let root = &sheets[0].root;
        assert_eq!(root.title, "中心主题");
        assert_eq!(root.children.len(), 2);
        assert_eq!(root.children[0].collapsed, Some(true));
        assert_eq!(root.children[0].children[0].title, "前端");
        assert_eq!(root.children[1].title, "设计 & 体验");
    }

    #[test]
    fn zip_write_read_roundtrip() {
        let sheets = parse_content_json(r#"[{"id":"s1","title":"T","structureClass":"org.xmind.ui.map.unbalanced","rootTopic":{"id":"r","title":"R","children":{"attached":[{"id":"c","title":"C"}]}}}]"#).unwrap();
        let doc = MapDoc { sheets, active_sheet_id: "s1".into() };
        let path = std::env::temp_dir().join("minmap-unit-test.xmind");
        write_xmind(&path, &doc).unwrap();
        let back = read_xmind(&path).unwrap();
        assert_eq!(back.sheets.len(), 1);
        assert_eq!(back.sheets[0].structure, "mindmap");
        assert_eq!(back.sheets[0].root.children[0].title, "C");
        let _ = std::fs::remove_file(&path);
    }
}
