use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicTask {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assignee: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicImage {
    pub src: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicAttachment {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<TopicTask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<TopicImage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<TopicAttachment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset_y: Option<f64>,
    /// 是否为主中心主题之外的独立中心主题（画布自由摆放）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floating_center: Option<bool>,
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
    /// 多选分组时包含的全部根节点 id（topic_id 为其中第一个）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub topic_id: String,
    /// 多选概要时包含的全部根节点 id（topic_id 为其中第一个）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic_ids: Option<Vec<String>>,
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
    pub edge_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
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
    } else if s.contains("timeline") {
        "timeline"
    } else if s.contains("fishbone") {
        "fishbone"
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
        "timeline" => "org.xmind.ui.timeline.horizontal",
        "fishbone" => "org.xmind.ui.fishbone.right",
        _ => "org.xmind.ui.logic.right",
    }
}

/// 解析本应用自定义的布局结构字段；兼容旧版 branch 结构并归并为思维导图
fn layout_from_custom(name: &str) -> Option<&'static str> {
    match name {
        "logical-right" => Some("logical-right"),
        "logical-left" => Some("logical-left"),
        "mindmap" | "branch" => Some("mindmap"),
        "org" => Some("org"),
        "timeline" => Some("timeline"),
        "fishbone" => Some("fishbone"),
        _ => None,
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

/// 读取自定义字段：优先新字段名（不带冒号，避免 XMind 当成未声明的 XML 命名空间前缀），兼容旧版 `minmap:` 字段
fn custom_value<'a>(v: &'a Value, new_key: &str, old_key: &str) -> Option<&'a Value> {
    v.get(new_key).or_else(|| v.get(old_key))
}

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
        let edge_style = custom_value(s, "minmapEdgeStyle", "minmap:edgeStyle")
            .and_then(|x| x.as_str())
            .map(|x| x.to_string());
        let structure = custom_value(s, "minmapStructure", "minmap:structure")
            .and_then(|x| x.as_str())
            .and_then(layout_from_custom)
            .unwrap_or_else(|| structure_from_class(cls));
        let edge_width = custom_value(s, "minmapEdgeWidth", "minmap:edgeWidth")
            .and_then(|x| x.as_f64())
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n.clamp(0.8, 8.0));
        let relationships = custom_value(s, "minmapRelationships", "minmap:relationships")
            .and_then(|x| serde_json::from_value::<Vec<Relationship>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        let boundaries = custom_value(s, "minmapBoundaries", "minmap:boundaries")
            .and_then(|x| serde_json::from_value::<Vec<Boundary>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        let summaries = custom_value(s, "minmapSummaries", "minmap:summaries")
            .and_then(|x| serde_json::from_value::<Vec<Summary>>(x.clone()).ok())
            .filter(|v| !v.is_empty());
        let font_family = custom_value(s, "minmapFontFamily", "minmap:fontFamily")
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|x| !x.is_empty() && *x != "default")
            .map(|x| x.to_string());
        sheets.push(Sheet {
            id,
            title,
            structure: structure.to_string(),
            root: parse_json_topic(root_v),
            edge_style,
            edge_width,
            font_family,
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
    let offset_x = custom_value(v, "minmapOffsetX", "minmap:offsetX")
        .and_then(|x| x.as_f64())
        .filter(|n| n.is_finite() && *n != 0.0);
    let offset_y = custom_value(v, "minmapOffsetY", "minmap:offsetY")
        .and_then(|x| x.as_f64())
        .filter(|n| n.is_finite() && *n != 0.0);
    let floating_center = custom_value(v, "minmapFloatingCenter", "minmap:floatingCenter")
        .and_then(|x| x.as_bool())
        .or_else(|| v.get("floatingCenter").and_then(|x| x.as_bool()))
        .filter(|x| *x)
        .map(|_| true);
    let icon = v
        .get("icon")
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut style = v
        .pointer("/style/properties")
        .and_then(|p| p.as_object())
        .and_then(|m| {
            parse_style_pairs(
                m.iter()
                    .map(|(k, val)| (k.as_str(), val.as_str().unwrap_or(""))),
            )
        });
    // 形状与支路颜色存放在节点顶层自定义字段，避免写入 style.properties 后被 XMind 当作未声明命名空间属性
    let top_shape = v
        .get("minmapShape")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let top_branch_color = v
        .get("minmapBranchColor")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if top_shape.is_some() || top_branch_color.is_some() {
        let st = style.get_or_insert_with(TopicStyle::default);
        if let Some(shape) = top_shape {
            st.shape = Some(shape.to_string());
        }
        if let Some(color) = top_branch_color {
            st.branch_color = Some(color.to_string());
        }
    }
    if let Some(font) = v
        .get("minmapFontFamily")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let st = style.get_or_insert_with(TopicStyle::default);
        st.font_family = Some(font.to_string());
    }
    let task = custom_value(v, "minmapTask", "minmap:task").and_then(parse_json_task);
    let image = parse_json_image(v.get("image"));
    let attachments = parse_json_attachments(custom_value(v, "minmapAttachments", "minmap:attachments"));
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
        task,
        image,
        attachments,
        offset_x,
        offset_y,
        floating_center,
    }
}

/// 解析自定义任务字段（minmap:task）
fn parse_json_task(v: &Value) -> Option<TopicTask> {
    let obj = v.as_object()?;
    let task = TopicTask {
        done: obj.get("done").and_then(|x| x.as_bool()),
        progress: obj
            .get("progress")
            .and_then(|x| x.as_i64())
            .map(|n| n.clamp(0, 100) as i32),
        assignee: obj
            .get("assignee")
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        due: obj
            .get("due")
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    };
    Some(task)
}

/// 解析 XMind 节点的 image 字段（{ src: "resources/xxx.png" } 或纯字符串）
fn parse_json_image(v: Option<&Value>) -> Option<TopicImage> {
    let val = v?;
    let src = match val {
        Value::String(s) => s.trim().to_string(),
        Value::Object(o) => o
            .get("src")
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())?,
        _ => return None,
    };
    if src.is_empty() {
        return None;
    }
    let width = val.get("width").and_then(|x| x.as_f64());
    let height = val.get("height").and_then(|x| x.as_f64());
    Some(TopicImage {
        src,
        path: None,
        width,
        height,
    })
}

fn parse_json_attachments(v: Option<&Value>) -> Option<Vec<TopicAttachment>> {
    let arr = v?.as_array()?;
    let list: Vec<TopicAttachment> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let id = obj
                .get("id")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let name = obj
                .get("name")
                .and_then(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())?;
            Some(TopicAttachment {
                id,
                name,
                data: None,
                path: obj.get("path").and_then(|x| x.as_str()).map(|s| s.to_string()),
                size: obj.get("size").and_then(|x| x.as_u64()),
            })
        })
        .collect();
    if list.is_empty() {
        None
    } else {
        Some(list)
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
        task: None,
        image: None,
        attachments: None,
        offset_x: None,
        offset_y: None,
        floating_center: None,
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
            edge_width: None,
            font_family: None,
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
    // 图片 / 附件资源：解压后回填为 dataURL
    let mut resources: HashMap<String, Vec<u8>> = HashMap::new();
    const MAX_ENTRY: u64 = 32 * 1024 * 1024;
    const MAX_TOTAL: u64 = 96 * 1024 * 1024;
    let mut total: u64 = 0;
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
        } else if name.starts_with("resources/") || name.starts_with("attachments/") {
            let size = entry.size();
            if size > MAX_ENTRY || total.saturating_add(size) > MAX_TOTAL {
                continue;
            }
            let mut buf: Vec<u8> = Vec::with_capacity(size.min(MAX_ENTRY) as usize);
            if entry.read_to_end(&mut buf).is_ok() {
                total = total.saturating_add(buf.len() as u64);
                resources.insert(name, buf);
            }
        }
    }
    let mut sheets = if let Some(j) = content_json {
        parse_content_json(&j)?
    } else if let Some(x) = content_xml {
        parse_content_xml(&x)?
    } else {
        return Err("XMind 文件中未找到 content.json 或 content.xml".to_string());
    };
    if sheets.is_empty() {
        return Err("XMind 文件中没有可用的画布内容".to_string());
    }
    if !resources.is_empty() {
        for sheet in sheets.iter_mut() {
            hydrate_topic_resources(&mut sheet.root, &resources);
        }
    }
    let active_sheet_id = sheets[0].id.clone();
    Ok(MapDoc {
        sheets,
        active_sheet_id,
    })
}

fn mime_of(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else if lower.ends_with(".txt") || lower.ends_with(".md") {
        "text/plain"
    } else {
        "application/octet-stream"
    }
}

/// 把 ZIP 内的资源引用替换为 dataURL（便于前端直接显示，无需再次访问文件）
fn hydrate_topic_resources(topic: &mut Topic, resources: &HashMap<String, Vec<u8>>) {
    if let Some(image) = topic.image.as_mut() {
        if !image.src.starts_with("data:") {
            if let Some(bytes) = resources.get(&image.src).cloned() {
                let mime = mime_of(&image.src);
                image.path = Some(image.src.clone());
                image.src = format!("data:{mime};base64,{}", B64.encode(&bytes));
            }
        }
    }
    if let Some(list) = topic.attachments.as_mut() {
        for att in list.iter_mut() {
            if let Some(p) = att.path.clone() {
                if let Some(bytes) = resources.get(&p).cloned() {
                    let mime = mime_of(&p);
                    att.data = Some(format!("data:{mime};base64,{}", B64.encode(&bytes)));
                    att.size = Some(bytes.len() as u64);
                }
            }
        }
    }
    for child in topic.children.iter_mut() {
        hydrate_topic_resources(child, resources);
    }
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
    if let Some(task) = &t.task {
        let mut m = serde_json::Map::new();
        if task.done == Some(true) {
            m.insert("done".to_string(), json!(true));
        }
        if let Some(p) = task.progress {
            if p > 0 {
                m.insert("progress".to_string(), json!(p));
            }
        }
        if let Some(a) = &task.assignee {
            if !a.trim().is_empty() {
                m.insert("assignee".to_string(), json!(a.trim()));
            }
        }
        if let Some(d) = &task.due {
            if !d.trim().is_empty() {
                m.insert("due".to_string(), json!(d.trim()));
            }
        }
        obj.insert("minmapTask".to_string(), Value::Object(m));
    }
    if let Some(image) = &t.image {
        if !image.src.is_empty() {
            let mut m = serde_json::Map::new();
            m.insert("src".to_string(), json!(image.src));
            if let Some(w) = image.width {
                m.insert("width".to_string(), json!(w));
            }
            if let Some(h) = image.height {
                m.insert("height".to_string(), json!(h));
            }
            obj.insert("image".to_string(), Value::Object(m));
        }
    }
    if let Some(list) = &t.attachments {
        if !list.is_empty() {
            obj.insert("minmapAttachments".to_string(), json!(list));
        }
    }
    if let Some(ox) = t.offset_x {
        if ox != 0.0 {
            obj.insert("minmapOffsetX".to_string(), json!(ox));
        }
    }
    if let Some(oy) = t.offset_y {
        if oy != 0.0 {
            obj.insert("minmapOffsetY".to_string(), json!(oy));
        }
    }
    if t.floating_center == Some(true) {
        obj.insert("minmapFloatingCenter".to_string(), json!(true));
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
        // 形状与支路颜色写入节点顶层字段：style.properties 会被 XMind 生成带命名空间前缀的 XML 属性
        if let Some(shape) = &style.shape {
            obj.insert("minmapShape".to_string(), json!(shape));
        }
        if let Some(bc) = &style.branch_color {
            obj.insert("minmapBranchColor".to_string(), json!(bc));
        }
        if let Some(ff) = &style.font_family {
            if !ff.trim().is_empty() {
                obj.insert("minmapFontFamily".to_string(), json!(ff));
            }
        }
    }
    Value::Object(obj)
}

/// 文件名安全化：去掉路径分隔符等可能造成目录穿越的字符
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '_' || c == '-').to_string();
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed
    }
}

fn ext_of_mime(mime: &str) -> &'static str {
    let m = mime.trim().to_lowercase();
    match m.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "application/pdf" => "pdf",
        _ => "bin",
    }
}

fn decode_data_url(src: &str) -> Option<(String, Vec<u8>)> {
    let rest = src.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    if !meta.ends_with(";base64") {
        return None;
    }
    let mime = meta.trim_end_matches(";base64").to_string();
    let bytes = B64.decode(data).ok()?;
    Some((mime, bytes))
}

/// 把 dataURL 形式的图片 / 附件写入 ZIP 资源，并把节点字段改为资源路径引用
fn persist_topic_resources(topic: &mut Topic, entries: &mut HashMap<String, Vec<u8>>) {
    if let Some(image) = topic.image.as_mut() {
        if image.src.starts_with("data:") {
            if let Some((mime, bytes)) = decode_data_url(&image.src) {
                let name = format!(
                    "resources/{}.{}",
                    sanitize_file_name(&topic.id),
                    ext_of_mime(&mime)
                );
                entries.insert(name.clone(), bytes);
                image.src = name.clone();
                image.path = Some(name);
            }
        }
    }
    if let Some(list) = topic.attachments.as_mut() {
        for att in list.iter_mut() {
            if let Some(data) = att.data.as_ref() {
                if data.starts_with("data:") {
                    if let Some((_mime, bytes)) = decode_data_url(data) {
                        let name = format!(
                            "attachments/{}-{}",
                            sanitize_file_name(&att.id),
                            sanitize_file_name(&att.name)
                        );
                        let size = bytes.len() as u64;
                        entries.insert(name.clone(), bytes);
                        att.path = Some(name);
                        att.size = Some(size);
                        att.data = None;
                    }
                }
            }
        }
    }
    for child in topic.children.iter_mut() {
        persist_topic_resources(child, entries);
    }
}

pub fn serialize_xmind(doc: &MapDoc) -> Result<HashMap<String, Vec<u8>>, String> {
    let mut work = doc.clone();
    let mut entries: HashMap<String, Vec<u8>> = HashMap::new();
    for sheet in work.sheets.iter_mut() {
        persist_topic_resources(&mut sheet.root, &mut entries);
    }
    let sheets_json: Vec<Value> = work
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
                    obj.insert("minmapEdgeStyle".to_string(), json!(es));
                }
            }
            if let Some(ew) = s.edge_width {
                if ew.is_finite() && ew > 0.0 && (ew - 1.6).abs() > 0.01 {
                    obj.insert("minmapEdgeWidth".to_string(), json!(ew));
                }
            }
            if let Some(ff) = &s.font_family {
                if !ff.trim().is_empty() && ff != "default" {
                    obj.insert("minmapFontFamily".to_string(), json!(ff));
                }
            }
            if let Some(rels) = &s.relationships {
                if !rels.is_empty() {
                    obj.insert("minmapRelationships".to_string(), json!(rels));
                }
            }
            if let Some(bs) = &s.boundaries {
                if !bs.is_empty() {
                    obj.insert("minmapBoundaries".to_string(), json!(bs));
                }
            }
            if let Some(ss) = &s.summaries {
                if !ss.is_empty() {
                    obj.insert("minmapSummaries".to_string(), json!(ss));
                }
            }
            Value::Object(obj)
        })
        .collect();
    let content = serde_json::to_string_pretty(&sheets_json)
        .map_err(|e| format!("序列化 content.json 失败：{e}"))?;
    let metadata = serde_json::to_string_pretty(&json!({
        "creator": { "name": "Minmap", "version": "0.1.0" },
        "activeSheetId": work.active_sheet_id,
    }))
    .map_err(|e| e.to_string())?;

    entries.insert("content.json".to_string(), content.into_bytes());
    entries.insert("metadata.json".to_string(), metadata.into_bytes());

    // manifest 列出所有条目（含图片 / 附件资源），保持与官方文件结构一致
    let mut file_entries = serde_json::Map::new();
    for name in entries.keys() {
        file_entries.insert(name.clone(), json!({}));
    }
    file_entries.insert("manifest.json".to_string(), json!({}));
    let manifest = serde_json::to_string_pretty(&json!({ "file-entries": file_entries }))
        .map_err(|e| e.to_string())?;
    entries.insert("manifest.json".to_string(), manifest.into_bytes());
    Ok(entries)
}

#[cfg(target_os = "windows")]
fn replace_file_atomic(tmp: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: u32,
        ) -> i32;
    }

    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;

    let from: Vec<u16> = tmp.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let ok = unsafe {
        MoveFileExW(
            from.as_ptr(),
            to.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
fn replace_file_atomic(tmp: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::rename(tmp, target)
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
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "minmap.xmind".to_string());
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_file_name(format!(".{file_name}.tmp-{}-{stamp}", std::process::id()));

    // 先把完整 ZIP 写入同目录临时文件并落盘，再原子替换目标文件，避免中途失败损坏原文件
    let write_result = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp)?;
        file.write_all(&buf.into_inner())?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("保存文件失败：{err}"));
    }
    if let Err(err) = replace_file_atomic(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("替换文件失败：{err}"));
    }
    Ok(())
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
    fn custom_fields_avoid_namespace_prefix_and_keep_compat() {
        // 旧文件里 shape/branchColor 写在 style.properties 中（minmap: 前缀），仍应能读取
        let legacy = r##"[{"id":"s1","title":"T","minmap:edgeStyle":"elbow","minmap:edgeWidth":3.2,"minmapStructure":"branch","rootTopic":{"id":"r","title":"R","children":{"attached":[{"id":"c","title":"C","minmap:task":{"done":true},"style":{"id":"st","type":"topic","properties":{"svg:fill":"#fff","minmap:shape":"pill","minmap:branchColor":"#ef4444"}}}]}}}]"##;
        let sheets = parse_content_json(legacy).unwrap();
        assert_eq!(sheets[0].edge_style.as_deref(), Some("elbow"));
        assert_eq!(sheets[0].edge_width, Some(3.2));
        // 旧版 branch 结构归并为思维导图
        assert_eq!(sheets[0].structure, "mindmap");
        let child = &sheets[0].root.children[0];
        assert_eq!(child.task.as_ref().unwrap().done, Some(true));
        let legacy_style = child.style.as_ref().unwrap();
        assert_eq!(legacy_style.shape.as_deref(), Some("pill"));
        assert_eq!(legacy_style.branch_color.as_deref(), Some("#ef4444"));

        let doc = MapDoc { sheets, active_sheet_id: "s1".into() };
        let entries = serialize_xmind(&doc).unwrap();
        let content = String::from_utf8(entries["content.json"].clone()).unwrap();
        // 生成的 content.json 里不能再出现带冒号的自定义字段，XMind 会把样式属性当 XML 属性导致命名空间报错
        assert!(!content.contains("minmap:"), "content.json 不应包含 minmap: 前缀字段：{content}");
        assert!(!content.contains("minmapStructure"), "不再写入冗余的树枝状自定义字段");
        assert!(content.contains("minmapShape"));
        assert!(content.contains("minmapBranchColor"));

        let reparsed = parse_content_json(&content).unwrap();
        let style = reparsed[0].root.children[0].style.as_ref().unwrap();
        assert_eq!(style.fill.as_deref(), Some("#fff"));
        assert_eq!(style.shape.as_deref(), Some("pill"));
        assert_eq!(style.branch_color.as_deref(), Some("#ef4444"));
        assert_eq!(reparsed[0].root.children[0].task.as_ref().unwrap().done, Some(true));
        assert_eq!(reparsed[0].edge_style.as_deref(), Some("elbow"));
        assert_eq!(reparsed[0].edge_width, Some(3.2));
        assert_eq!(reparsed[0].structure, "mindmap");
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

    #[test]
    fn zip_write_overwrites_existing_file_without_leftovers() {
        let dir = std::env::temp_dir().join(format!("minmap-overwrite-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("overwrite.xmind");
        let make_doc = |title: &str| {
            let sheets = parse_content_json(&format!(
                r#"[{{"id":"s1","title":"T","rootTopic":{{"id":"r","title":"{title}"}}}}]"#
            ))
            .unwrap();
            MapDoc {
                sheets,
                active_sheet_id: "s1".into(),
            }
        };
        write_xmind(&path, &make_doc("第一版")).unwrap();
        write_xmind(&path, &make_doc("第二版")).unwrap();
        let back = read_xmind(&path).unwrap();
        assert_eq!(back.sheets[0].root.title, "第二版");
        let leftovers: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "不应残留临时文件：{leftovers:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn task_image_attachment_roundtrip() {
        let mut sheets = parse_content_json(
            r#"[{"id":"s1","title":"T","rootTopic":{"id":"r","title":"R","children":{"attached":[{"id":"c1","title":"任务"}]}}}]"#,
        )
        .unwrap();
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        {
            let child = &mut sheets[0].root.children[0];
            child.task = Some(TopicTask {
                done: Some(true),
                progress: Some(60),
                assignee: Some("张三".into()),
                due: Some("2026-01-12".into()),
            });
            child.image = Some(TopicImage {
                src: png.to_string(),
                path: None,
                width: None,
                height: None,
            });
            child.attachments = Some(vec![TopicAttachment {
                id: "att-1".into(),
                name: "../危险 名称.txt".into(),
                data: Some("data:text/plain;base64,aGVsbG8=".into()),
                path: None,
                size: None,
            }]);
        }
        let doc = MapDoc {
            sheets,
            active_sheet_id: "s1".into(),
        };
        let path = std::env::temp_dir().join("minmap-unit-task.xmind");
        write_xmind(&path, &doc).unwrap();

        // 资源写入 ZIP，且附件名不能带路径穿越
        let file = File::open(&path).unwrap();
        let mut zip = zip::ZipArchive::new(file).unwrap();
        let names: Vec<String> = (0..zip.len())
            .map(|i| zip.by_index(i).unwrap().name().to_string())
            .collect();
        assert!(names.iter().any(|n| n.starts_with("resources/c1.")));
        assert!(names.iter().any(|n| n.starts_with("attachments/att-1-")));
        assert!(!names.iter().any(|n| n.contains("..")));

        let back = read_xmind(&path).unwrap();
        let topic = &back.sheets[0].root.children[0];
        let task = topic.task.as_ref().expect("任务属性应保留");
        assert_eq!(task.done, Some(true));
        assert_eq!(task.progress, Some(60));
        assert_eq!(task.assignee.as_deref(), Some("张三"));
        assert_eq!(task.due.as_deref(), Some("2026-01-12"));
        let image = topic.image.as_ref().expect("图片应保留");
        assert_eq!(image.src, png, "读取后图片应还原为 dataURL");
        assert_eq!(image.path.as_deref(), Some("resources/c1.png"));
        let att = &topic.attachments.as_ref().expect("附件应保留")[0];
        assert_eq!(att.data.as_deref(), Some("data:text/plain;base64,aGVsbG8="));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn sanitize_resource_names() {
        assert_eq!(sanitize_file_name("../../evil.png"), "evil.png");
        assert!(!sanitize_file_name("a/b\\c:d.txt").contains(['/', '\\', ':']));
        assert_eq!(sanitize_file_name(""), "file");
    }

    #[test]
    fn timeline_and_fishbone_structure_mapping() {
        assert_eq!(structure_to_class("timeline"), "org.xmind.ui.timeline.horizontal");
        assert_eq!(structure_from_class("org.xmind.ui.timeline.horizontal"), "timeline");
        assert_eq!(structure_to_class("fishbone"), "org.xmind.ui.fishbone.right");
        assert_eq!(structure_from_class("org.xmind.ui.fishbone.right"), "fishbone");
        assert_eq!(layout_from_custom("timeline"), Some("timeline"));
        assert_eq!(layout_from_custom("fishbone"), Some("fishbone"));
    }

    #[test]
    fn font_family_roundtrip() {
        let raw = r##"[{"id":"s1","title":"T","minmapFontFamily":"kaiti","rootTopic":{"id":"r","title":"R","minmapFontFamily":"yahei","children":{"attached":[{"id":"c","title":"C","minmapFontFamily":"simsun"}]}}}]"##;
        let sheets = parse_content_json(raw).unwrap();
        assert_eq!(sheets[0].font_family.as_deref(), Some("kaiti"));
        assert_eq!(
            sheets[0].root.style.as_ref().and_then(|s| s.font_family.as_deref()),
            Some("yahei")
        );
        assert_eq!(
            sheets[0].root.children[0].style.as_ref().and_then(|s| s.font_family.as_deref()),
            Some("simsun")
        );

        let doc = MapDoc { sheets, active_sheet_id: "s1".into() };
        let entries = serialize_xmind(&doc).unwrap();
        let content = String::from_utf8(entries["content.json"].clone()).unwrap();
        assert!(content.contains("minmapFontFamily"));
        let reparsed = parse_content_json(&content).unwrap();
        assert_eq!(reparsed[0].font_family.as_deref(), Some("kaiti"));
        assert_eq!(
            reparsed[0].root.style.as_ref().and_then(|s| s.font_family.as_deref()),
            Some("yahei")
        );
        assert_eq!(
            reparsed[0].root.children[0].style.as_ref().and_then(|s| s.font_family.as_deref()),
            Some("simsun")
        );
    }
}
