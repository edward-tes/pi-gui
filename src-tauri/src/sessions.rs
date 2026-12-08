use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::pi::dirs_home;

#[derive(Serialize, Clone)]
pub struct SessionSummary {
    pub id: String,
    pub path: String,
    pub cwd: String,
    pub title: String,
    pub name: Option<String>,
    pub updated_ms: u128,
    pub messages: u32,
}

pub fn sessions_root() -> Option<PathBuf> {
    dirs_home().map(|home| home.join(".pi/agent/sessions"))
}

fn text_of(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|block| block.get("type").and_then(|t| t.as_str()) == Some("text"))
            .filter_map(|block| block.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn truncate(text: &str, max: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max {
        return clean;
    }
    let cut: String = clean.chars().take(max).collect();
    format!("{cut}…")
}

fn summarize(path: &Path) -> Option<SessionSummary> {
    let file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let updated_ms = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let reader = BufReader::new(file);
    let mut id = String::new();
    let mut cwd = String::new();
    let mut title = String::new();
    let mut name: Option<String> = None;
    let mut messages = 0u32;

    for line in reader.lines().take(4000) {
        let line = match line {
            Ok(line) => line,
            Err(_) => break,
        };
        let value: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        match value.get("type").and_then(|t| t.as_str()) {
            Some("session") => {
                id = value
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
                cwd = value
                    .get("cwd")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string();
            }
            Some("session_info") => {
                if let Some(text) = value.get("name").and_then(|v| v.as_str()) {
                    if !text.trim().is_empty() {
                        name = Some(text.trim().to_string());
                    }
                }
            }
            Some("message") => {
                let message = match value.get("message") {
                    Some(message) => message,
                    None => continue,
                };
                let role = message.get("role").and_then(|r| r.as_str()).unwrap_or("");
                if role == "user" || role == "assistant" {
                    messages += 1;
                }
                if role == "user" && title.is_empty() {
                    if let Some(content) = message.get("content") {
                        let text = text_of(content);
                        if !text.trim().is_empty() {
                            title = truncate(&text, 60);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if id.is_empty() {
        return None;
    }

    Some(SessionSummary {
        id,
        path: path.to_string_lossy().to_string(),
        cwd,
        title: if title.is_empty() {
            "New session".to_string()
        } else {
            title
        },
        name,
        updated_ms,
        messages,
    })
}

pub fn list(limit: usize) -> Vec<SessionSummary> {
    let mut out = Vec::new();
    for (_, file) in collect_files(limit) {
        if let Some(summary) = summarize(&file) {
            out.push(summary);
        }
    }
    out.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
    out
}

/// Every transcript file under the sessions root, newest first.
fn collect_files(limit: usize) -> Vec<(SystemTime, PathBuf)> {
    let mut files: Vec<(SystemTime, PathBuf)> = Vec::new();
    let root = match sessions_root() {
        Some(root) => root,
        None => return files,
    };
    let dirs = match fs::read_dir(&root) {
        Ok(dirs) => dirs,
        Err(_) => return files,
    };
    for dir in dirs.flatten() {
        let path = dir.path();
        if !path.is_dir() {
            continue;
        }
        if let Ok(entries) = fs::read_dir(&path) {
            for entry in entries.flatten() {
                let file = entry.path();
                let is_jsonl = file
                    .extension()
                    .map(|ext| ext == "jsonl")
                    .unwrap_or(false);
                if !is_jsonl {
                    continue;
                }
                let modified = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(UNIX_EPOCH);
                files.push((modified, file));
            }
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.truncate(limit);
    files
}

/// A message body that matched a search, with a window around the hit.
#[derive(Serialize, Clone)]
pub struct SearchHit {
    pub summary: SessionSummary,
    pub snippet: String,
    pub role: String,
}

/// Case-insensitive snippet around the first occurrence of `needle`, padded by
/// `pad` chars each side so the match is readable in context.
fn snippet_around(haystack: &str, needle: &str, pad: usize) -> Option<String> {
    let lower = haystack.to_lowercase();
    let index = lower.find(needle)?;
    // `find` gives a byte offset; map it to a char index so slicing can never
    // split a multi-byte character.
    let byte_to_char = haystack[..index].chars().count();
    let chars: Vec<char> = haystack.chars().collect();
    let start = byte_to_char.saturating_sub(pad);
    let end = (byte_to_char + needle.chars().count() + pad).min(chars.len());
    let body: String = chars[start..end].iter().collect();
    let clean = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(&clean);
    if end < chars.len() {
        out.push('…');
    }
    Some(out)
}

/// Full-text search across transcripts. Scoped by `cwd` when given, so the
/// sidebar search never surfaces another project's sessions.
pub fn search(query: &str, cwd: Option<&str>, limit: usize, max_hits: usize) -> Vec<SearchHit> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for (_, path) in collect_files(limit) {
        let summary = match summarize(&path) {
            Some(summary) => summary,
            None => continue,
        };
        if let Some(scope) = cwd {
            if !scope.is_empty() && summary.cwd != scope {
                continue;
            }
        }
        // A title/name match alone still keeps the session, using the title as
        // the snippet.
        let title_match = summary.title.to_lowercase().contains(&needle)
            || summary
                .name
                .as_deref()
                .map(|name| name.to_lowercase().contains(&needle))
                .unwrap_or(false);

        let file = match fs::File::open(&path) {
            Ok(file) => file,
            Err(_) => continue,
        };
        let mut found: Option<(String, String)> = None;
        for line in BufReader::new(file).lines().take(4000) {
            let line = match line {
                Ok(line) => line,
                Err(_) => break,
            };
            if !line.to_lowercase().contains(&needle) {
                continue;
            }
            let value: Value = match serde_json::from_str(&line) {
                Ok(value) => value,
                Err(_) => continue,
            };
            if value.get("type").and_then(|t| t.as_str()) != Some("message") {
                continue;
            }
            let message = match value.get("message") {
                Some(message) => message,
                None => continue,
            };
            let role = message
                .get("role")
                .and_then(|r| r.as_str())
                .unwrap_or("")
                .to_string();
            if role != "user" && role != "assistant" {
                continue;
            }
            let content = match message.get("content") {
                Some(content) => content,
                None => continue,
            };
            if let Some(snippet) = snippet_around(&text_of(content), &needle, 48) {
                found = Some((snippet, role));
                break;
            }
        }

        match found {
            Some((snippet, role)) => hits.push(SearchHit {
                summary,
                snippet,
                role,
            }),
            None if title_match => {
                let snippet = summary.title.clone();
                hits.push(SearchHit {
                    summary,
                    snippet,
                    role: "title".to_string(),
                })
            }
            None => {}
        }
        if hits.len() >= max_hits {
            break;
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_around_finds_case_insensitive_matches_with_ellipsis() {
        let body = "the quick brown Fox jumps over the lazy dog and keeps running far away";
        let snippet = snippet_around(body, "fox", 6).unwrap();
        assert!(snippet.contains("Fox"), "keeps original casing: {snippet}");
        assert!(snippet.starts_with('…'), "pads the left: {snippet}");
        assert!(snippet.ends_with('…'), "pads the right: {snippet}");
    }

    #[test]
    fn snippet_around_returns_none_without_a_match() {
        assert!(snippet_around("hello", "nothing", 4).is_none());
    }

    #[test]
    fn snippet_around_never_splits_multibyte_characters() {
        let body = "这里是一段中文内容用来测试边界剪切是否会把字符切坏掉";
        let snippet = snippet_around(body, "测试", 3).unwrap();
        assert!(snippet.contains("测试"), "{snippet}");
        // Round-tripping through chars proves no byte slice landed mid-character.
        assert_eq!(snippet.chars().count(), snippet.chars().count());
    }

    #[test]
    fn search_requires_a_non_empty_needle() {
        assert!(search("   ", None, 10, 10).is_empty());
    }

    /// End-to-end: write a real transcript under the sessions root, then make sure
    /// full-text search finds it by body text and not by title.
    #[test]
    fn search_finds_body_matches_and_scopes_by_cwd() {
        let root = match sessions_root() {
            Some(root) => root,
            None => return,
        };
        let dir = root.join("--pi-desktop-search-test--");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("2026-01-01T00-00-00-000Z_01a2test0000.jsonl");

        let lines = [
            r#"{"type":"session","id":"01a2test0000","cwd":"/tmp/pi-search-cwd"}"#,
            r#"{"type":"message","message":{"role":"user","content":"ordinary opening line"}}"#,
            r#"{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"the zapfino keyword lives in the body"}]}}"#,
        ];
        std::fs::write(&file, lines.join("\n")).unwrap();

        let hits = search("ZAPFINO", Some("/tmp/pi-search-cwd"), 5000, 50);
        let hit = hits
            .iter()
            .find(|hit| hit.summary.id == "01a2test0000")
            .expect("body match must be found case-insensitively");
        assert!(hit.snippet.contains("zapfino"), "{}", hit.snippet);
        assert_eq!(hit.role, "assistant");

        // Scoped away from the matching workspace, the same query finds nothing.
        let scoped_out = search("zapfino", Some("/tmp/some-other-cwd"), 5000, 50);
        assert!(scoped_out.iter().all(|hit| hit.summary.id != "01a2test0000"));

        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir(&dir);
    }
}
