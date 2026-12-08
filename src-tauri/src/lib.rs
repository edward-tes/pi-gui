mod pi;
mod sessions;

use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use pi::PiState;

fn prefs_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("prefs.json"))
}

fn read_prefs(app: &AppHandle) -> Value {
    prefs_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({}))
}

fn write_prefs(app: &AppHandle, value: &Value) {
    if let Some(file) = prefs_file(app) {
        if let Some(parent) = file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(file, value.to_string());
    }
}

/// Project paths persisted in `prefs.json`, newest activity first. A prefs file
/// written by an older build only has `workspace`, so fall back to that.
fn list_project_paths(app: &AppHandle) -> Vec<String> {
    let prefs = read_prefs(app);
    let mut paths: Vec<String> = prefs
        .get("projects")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    if paths.is_empty() {
        if let Some(workspace) = prefs.get("workspace").and_then(|v| v.as_str()) {
            paths.push(workspace.to_string());
        }
    }
    if let Ok(cwd) = std::env::var("PI_DESKTOP_CWD") {
        if !paths.contains(&cwd) && PathBuf::from(&cwd).is_dir() {
            paths.push(cwd);
        }
    }
    paths.retain(|path| PathBuf::from(path).is_dir());
    paths
}

fn stored_active(app: &AppHandle) -> Option<String> {
    let prefs = read_prefs(app);
    prefs
        .get("active")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| prefs.get("workspace").and_then(|v| v.as_str()).map(|s| s.to_string()))
}

fn load_workspace(app: &AppHandle) -> PathBuf {
    let paths = list_project_paths(app);
    if let Some(active) = stored_active(app) {
        if paths.iter().any(|path| path == &active) {
            return PathBuf::from(active);
        }
    }
    if let Some(first) = paths.first() {
        return PathBuf::from(first);
    }
    if let Ok(cwd) = std::env::var("PI_DESKTOP_CWD") {
        let candidate = PathBuf::from(cwd);
        if candidate.is_dir() {
            return candidate;
        }
    }
    pi::dirs_home().unwrap_or_else(|| PathBuf::from("/"))
}

fn persist_projects(app: &AppHandle, paths: &[String], active: &str) {
    let payload = json!({
        "workspace": active,
        "active": active,
        "projects": paths,
    });
    write_prefs(app, &payload);
}

fn activate(app: &AppHandle, workspace: &str) {
    let mut paths = list_project_paths(app);
    paths.retain(|path| path != workspace);
    paths.insert(0, workspace.to_string());
    persist_projects(app, &paths, workspace);
    app.state::<PiState>().set_active(workspace);
}

#[tauri::command]
async fn pi_send(
    app: AppHandle,
    command: Value,
    timeout_ms: Option<u64>,
    workspace: Option<String>,
) -> Result<Value, String> {
    pi::send(&app, workspace, command, timeout_ms).await
}

#[tauri::command]
fn pi_send_raw(
    app: AppHandle,
    payload: Value,
    workspace: Option<String>,
) -> Result<(), String> {
    pi::send_raw(&app, workspace, payload)
}

#[tauri::command]
fn list_projects(app: AppHandle) -> Value {
    let paths = list_project_paths(&app);
    let state = app.state::<PiState>();
    let active = state.active_string();
    let projects: Vec<Value> = paths
        .iter()
        .map(|path| {
            let running = state
                .proc_for(path)
                .map(|proc| proc.running())
                .unwrap_or(false);
            json!({ "path": path, "running": running })
        })
        .collect();
    json!({ "active": active, "projects": projects })
}

/// Make a project the active one. Its process is started lazily, but other
/// projects keep running so their in-flight turns are never interrupted.
#[tauri::command]
async fn switch_project(app: AppHandle, workspace: String) -> Result<Value, String> {
    let path = PathBuf::from(&workspace);
    if !path.is_dir() {
        return Err(format!("not a directory: {workspace}"));
    }
    activate(&app, &workspace);
    let state = app.state::<PiState>();
    let running = state
        .proc_for(&workspace)
        .map(|proc| proc.running())
        .unwrap_or(false);
    if !running {
        pi::start(&app, path)?;
    }
    Ok(json!({ "workspace": workspace }))
}

#[tauri::command]
fn remove_project(app: AppHandle, workspace: String) -> Result<Value, String> {
    let mut paths = list_project_paths(&app);
    paths.retain(|path| path != &workspace);
    if paths.is_empty() {
        return Err("至少保留一个项目".into());
    }
    pi::stop(&app, &workspace);
    let active = app.state::<PiState>().active_string();
    let next = if active == workspace {
        paths.first().cloned().unwrap_or_default()
    } else {
        active
    };
    persist_projects(&app, &paths, &next);
    app.state::<PiState>().set_active(&next);
    // The removed project used to be active: bring the replacement online so the
    // window is not left staring at a dead process.
    if next != workspace {
        let running = app
            .state::<PiState>()
            .proc_for(&next)
            .map(|proc| proc.running())
            .unwrap_or(false);
        if !running && PathBuf::from(&next).is_dir() {
            pi::start(&app, PathBuf::from(&next))?;
        }
    }
    Ok(json!({ "active": next, "projects": paths }))
}

const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    ".DS_Store",
    "Pods",
    ".idea",
    ".vscode",
];

fn walk_files(dir: &std::path::Path, root: &std::path::Path, out: &mut Vec<String>, limit: usize) {
    if out.len() >= limit {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    let mut items: Vec<_> = entries.filter_map(|e| e.ok()).collect();
    items.sort_by_key(|e| e.file_name());
    for entry in items {
        if out.len() >= limit {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') && name != ".env.example" {
            continue;
        }
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if file_type.is_dir() {
            if IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            walk_files(&path, root, out, limit);
        } else if file_type.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                out.push(rel.to_string_lossy().to_string());
            }
        }
    }
}

/// Flat file index for the composer's `@` completion. Depth-first, sorted,
/// capped so a huge repo cannot stall the UI.
#[tauri::command]
fn list_files(app: AppHandle, limit: Option<usize>) -> Value {
    let workspace = PathBuf::from(app.state::<PiState>().active_string());
    let cap = limit.unwrap_or(5000).clamp(50, 20_000);
    let mut files = Vec::new();
    walk_files(&workspace, &workspace, &mut files, cap);
    let truncated = files.len() >= cap;
    json!({ "workspace": workspace.to_string_lossy(), "files": files, "truncated": truncated })
}

#[tauri::command]
fn pi_status(app: AppHandle) -> Value {
    let state = app.state::<PiState>();
    let active = state.active_string();
    let proc = state.proc_for(&active);
    json!({
      "workspace": active,
      "bin": proc.as_ref().and_then(|p| p.bin.lock().unwrap().clone()),
      "running": proc.map(|p| p.running()).unwrap_or(false),
    })
}

#[tauri::command]
fn pi_restart(app: AppHandle, workspace: Option<String>) -> Result<Value, String> {
    pi::restart(&app, workspace)
}

#[tauri::command]
fn list_sessions(app: AppHandle) -> Value {
    let workspace = app.state::<PiState>().active_string();
    let all = sessions::list(240);
    let scoped: Vec<_> = all
        .iter()
        .filter(|session| session.cwd == workspace || workspace.is_empty())
        .cloned()
        .collect();
    json!({
      "workspace": workspace,
      "sessions": scoped,
      "total": all.len(),
    })
}

/// Full-text search across this workspace's transcripts. Returns snippets so the
/// sidebar can show *why* a session matched, not just its title.
#[tauri::command]
fn search_sessions(app: AppHandle, query: String, limit: Option<usize>) -> Value {
    let workspace = app.state::<PiState>().active_string();
    let max_hits = limit.unwrap_or(40).clamp(1, 200);
    let hits = sessions::search(&query, Some(&workspace), 240, max_hits);
    json!({ "workspace": workspace, "hits": hits })
}

/// Pick an unused name inside the trash folder, so repeated deletes never clobber.
fn unique_trash_path(trash: &std::path::Path, name: &str) -> PathBuf {
    let mut candidate = trash.join(name);
    let stem = std::path::Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_string());
    let ext = std::path::Path::new(name)
        .extension()
        .map(|s| s.to_string_lossy().to_string());
    let mut index = 1;
    while candidate.exists() && index < 1000 {
        let next = match &ext {
            Some(ext) => format!("{stem} {index}.{ext}"),
            None => format!("{stem} {index}"),
        };
        candidate = trash.join(next);
        index += 1;
    }
    candidate
}

/// Move `path` into `trash`, never clobbering an existing entry. Split out from
/// `trash_file` so tests can point it at a scratch directory instead of the
/// user's real Trash.
fn trash_into(trash: &std::path::Path, path: &std::path::Path) -> Result<String, String> {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .ok_or_else(|| "bad session path".to_string())?;
    std::fs::create_dir_all(trash).map_err(|e| format!("could not open Trash: {e}"))?;
    let target = unique_trash_path(trash, &name);
    std::fs::rename(path, &target).map_err(|e| format!("could not move to Trash: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// Deletion stays recoverable: move the transcript to the OS trash instead of
/// unlinking it.
fn trash_file(path: &std::path::Path) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let home = pi::dirs_home().ok_or_else(|| "no home directory".to_string())?;
        return trash_into(&home.join(".Trash"), path);
    }

    #[cfg(not(target_os = "macos"))]
    {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .ok_or_else(|| "bad session path".to_string())?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let target = path.with_file_name(format!("{name}.deleted-{stamp}"));
        std::fs::rename(path, &target).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().to_string())
    }
}

/// Delete a session transcript. Guarded so the UI can never wipe a file outside
/// the sessions root, and returns the trash path so the caller can mention it.
#[tauri::command]
fn delete_session(path: String) -> Result<String, String> {
    let root = sessions::sessions_root().ok_or_else(|| "sessions directory not found".to_string())?;
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let file = PathBuf::from(&path)
        .canonicalize()
        .map_err(|e| format!("session not found: {e}"))?;
    if !file.starts_with(&canonical_root) {
        return Err("refusing to delete a file outside the sessions directory".into());
    }
    if file.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
        return Err("refusing to delete a non-session file".into());
    }
    trash_file(&file)
}

/// Discover extension files pi auto-loads: global `~/.pi/agent/extensions`
/// plus project-local `.pi/extensions`. The UI lists them and can reveal one.
#[tauri::command]
fn list_extensions(app: AppHandle) -> Value {
    let workspace = app.state::<PiState>().active_string();
    let global = pi::dirs_home().map(|home| home.join(".pi/agent/extensions"));
    let project = Some(PathBuf::from(&workspace).join(".pi/extensions"));
    let mut extensions: Vec<Value> = Vec::new();

    for (root, scope) in [(global.clone(), "global"), (project.clone(), "project")] {
        let Some(root) = root else { continue };
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            let target = if file_type.is_dir() {
                ["index.ts", "index.js"]
                    .iter()
                    .map(|name| path.join(name))
                    .find(|candidate| candidate.is_file())
            } else {
                let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or("");
                if ext == "ts" || ext == "js" {
                    Some(path.clone())
                } else {
                    None
                }
            };
            let Some(target) = target else { continue };
            let name = entry.file_name().to_string_lossy().to_string();
            let bytes = std::fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
            extensions.push(json!({
              "name": name,
              "path": target.to_string_lossy(),
              "scope": scope,
              "bytes": bytes,
            }));
        }
    }

    json!({
      "extensions": extensions,
      "globalDir": global.map(|p| p.to_string_lossy().to_string()),
      "projectDir": project.map(|p| p.to_string_lossy().to_string()),
    })
}

fn plugin_roots(app: &AppHandle) -> Vec<(PathBuf, &'static str)> {
    let workspace = app.state::<PiState>().active_string();
    let mut roots = Vec::new();
    if let Some(home) = pi::dirs_home() {
        roots.push((home.join(".pi/agent/extensions"), "global"));
    }
    roots.push((PathBuf::from(workspace).join(".pi/extensions"), "project"));
    roots
}

fn plugin_updated_ms(path: &std::path::Path) -> u128 {
    std::fs::metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// Discover UI plugins: extension directories containing a `plugin.json`
/// manifest. Each manifest becomes a sidebar button backed by its own panel.
fn collect_plugins(app: &AppHandle) -> Vec<Value> {
    let mut plugins: Vec<Value> = Vec::new();
    for (root, scope) in plugin_roots(app) {
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let dir = entry.path();
            if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                continue;
            }
            let manifest = dir.join("plugin.json");
            if !manifest.is_file() {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&manifest) else { continue };
            let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
            let id = value
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| entry.file_name().to_string_lossy().to_string());
            let title = value
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| id.clone());
            let panel_type = value
                .get("panel")
                .and_then(|panel| panel.get("type"))
                .and_then(|v| v.as_str())
                .unwrap_or("markdown");
            plugins.push(json!({
              "id": id,
              "title": title,
              "icon": value.get("icon").and_then(|v| v.as_str()),
              "description": value.get("description").and_then(|v| v.as_str()),
              "scope": scope,
              "dir": dir.to_string_lossy(),
              "panelType": panel_type,
              "updatedMs": plugin_updated_ms(&manifest),
            }));
        }
    }
    plugins
}

#[tauri::command]
fn list_plugins(app: AppHandle) -> Value {
    json!({ "plugins": collect_plugins(&app) })
}

/// Read the panel file declared by `plugin.json`. The target is canonicalized
/// and must stay inside the plugin directory, so a manifest cannot escape it.
#[tauri::command]
fn read_plugin_panel(app: AppHandle, dir: String) -> Result<Value, String> {
    let dir_path = PathBuf::from(&dir);
    let Ok(canon_dir) = dir_path.canonicalize() else {
        return Err("插件目录不存在".into());
    };
    let allowed = plugin_roots(&app).into_iter().any(|(root, _)| {
        root.canonicalize()
            .map(|canon_root| canon_dir.starts_with(&canon_root))
            .unwrap_or(false)
    });
    if !allowed {
        return Err("插件目录不在允许范围内".into());
    }

    let manifest_path = canon_dir.join("plugin.json");
    let text = std::fs::read_to_string(&manifest_path)
        .map_err(|error| format!("读取 plugin.json 失败：{error}"))?;
    let value: Value = serde_json::from_str(&text)
        .map_err(|error| format!("plugin.json 解析失败：{error}"))?;
    let panel = value.get("panel");
    let panel_type = panel
        .and_then(|item| item.get("type"))
        .and_then(|v| v.as_str())
        .unwrap_or("markdown")
        .to_string();
    let rel = panel
        .and_then(|item| item.get("path"))
        .and_then(|v| v.as_str())
        .unwrap_or("panel.md");
    let target = canon_dir
        .join(rel)
        .canonicalize()
        .map_err(|error| format!("读取面板文件失败：{error}"))?;
    if !target.starts_with(&canon_dir) {
        return Err("面板路径必须位于插件目录内".into());
    }
    let content = std::fs::read_to_string(&target).map_err(|error| error.to_string())?;
    Ok(json!({
      "type": panel_type,
      "content": content,
      "updatedMs": plugin_updated_ms(&target),
    }))
}

#[tauri::command]
async fn pick_workspace(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    let slot = std::sync::Mutex::new(Some(tx));
    app.dialog()
        .file()
        .set_title("选择工作区")
        .pick_folder(move |picked: Option<tauri_plugin_dialog::FilePath>| {
            let sender = slot.lock().unwrap().take();
            if let Some(sender) = sender {
                let value = picked.and_then(|path| path.into_path().ok());
                let _ = sender.send(value.map(|p| p.to_string_lossy().to_string()));
            }
        });

    let picked = tokio::time::timeout(std::time::Duration::from_secs(900), rx)
        .await
        .map_err(|_| "dialog timed out".to_string())?
        .map_err(|_| "dialog closed".to_string())?;

    match picked {
        Some(path) => {
            let workspace = PathBuf::from(&path);
            activate(&app, &path);
            pi::start(&app, workspace)?;
            Ok(Some(path))
        }
        None => Ok(None),
    }
}

const IMAGE_MAX_BYTES: u64 = 12 * 1024 * 1024;

fn mime_of(path: &std::path::Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => Some("image/png"),
        Some("jpg") | Some("jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        _ => None,
    }
}

/// Read an image off disk and hand the renderer a data URL plus the raw base64
/// that the `prompt` command's `images` field expects.
#[tauri::command]
fn read_image(path: String) -> Result<Value, String> {
    let target = std::path::PathBuf::from(&path);
    if !target.is_file() {
        return Err(format!("not a file: {path}"));
    }
    let mime = mime_of(&target).ok_or_else(|| format!("unsupported image type: {path}"))?;
    let meta = std::fs::metadata(&target).map_err(|e| e.to_string())?;
    if meta.len() > IMAGE_MAX_BYTES {
        return Err(format!(
            "image too large ({} MB, limit {} MB)",
            meta.len() / 1024 / 1024,
            IMAGE_MAX_BYTES / 1024 / 1024
        ));
    }
    let bytes = std::fs::read(&target).map_err(|e| e.to_string())?;
    use base64::Engine as _;
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());
    Ok(json!({
      "path": path,
      "name": name,
      "mimeType": mime,
      "data": data,
      "bytes": meta.len(),
      "dataUrl": format!("data:{mime};base64,{data}"),
    }))
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("not found: {path}"));
    }
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open")
        .args(["-R", &path])
        .status();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer")
        .arg(format!("/select,{path}"))
        .status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open")
        .arg(target.parent().unwrap_or(&target))
        .status();

    result
        .map_err(|e| e.to_string())
        .and_then(|status| if status.success() { Ok(()) } else { Err("reveal failed".into()) })
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")) {
        return Err("unsupported url".into());
    }
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).status();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("cmd")
        .args(["/C", "start", "", &url])
        .status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&url).status();

    result.map_err(|e| e.to_string()).and_then(|status| {
        if status.success() {
            Ok(())
        } else {
            Err("failed to open url".into())
        }
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            pi_send,
            pi_send_raw,
            pi_status,
            pi_restart,
            list_projects,
            switch_project,
            remove_project,
            list_sessions,
            search_sessions,
            delete_session,
            list_files,
            list_extensions,
            list_plugins,
            read_plugin_panel,
            pick_workspace,
            read_image,
            reveal_in_finder,
            open_external
        ])
        .on_window_event(|window, event| {
            // macOS convention: closing the last window should keep the app (and the
            // pi child process) alive so the dock icon can bring it back. Destroying
            // the window would kill the RPC session and force a full restart.
            #[cfg(target_os = "macos")]
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let workspace = load_workspace(&handle);
            app.manage(PiState::new(workspace.clone()));
            activate(&handle, &workspace.to_string_lossy());

            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(200));
                if let Err(err) = pi::start(&handle, workspace.clone()) {
                    let _ = handle.emit(
                        "pi:status",
                        json!({
                          "phase": "error",
                          "error": err,
                          "workspace": workspace.to_string_lossy(),
                        }),
                    );
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Pi Agent Desktop");

    app.run(|app_handle, event| match event {
        RunEvent::Exit => {
            pi::stop_all(app_handle);
        }
        // Dock-icon click with no visible window: bring the existing one back
        // instead of making the user kill and relaunch the app.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                    // pi was never stopped, so the UI only has to re-read state.
                    let state = app_handle.state::<PiState>();
                    let active = state.active_string();
                    let ready = state
                        .proc_for(&active)
                        .map(|proc| proc.running())
                        .unwrap_or(false);
                    let _ = app_handle.emit(
                        "pi:status",
                        json!({
                          "phase": if ready { "ready" } else { "exited" },
                          "workspace": active,
                        }),
                    );
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_files_skips_noise_dirs_and_dotfiles() {
        let root = std::env::temp_dir().join(format!("pi-walk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for dir in ["src", "node_modules/pkg", ".git", "target", "dist"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        for file in [
            "src/main.rs",
            "src/nested/deep.rs",
            "node_modules/pkg/index.js",
            ".git/config",
            "target/debug.bin",
            "dist/bundle.js",
            "README.md",
            ".DS_Store",
        ] {
            let path = root.join(file);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&path, "x").unwrap();
        }

        let mut out = Vec::new();
        walk_files(&root, &root, &mut out, 500);
        out.sort();

        assert_eq!(out, vec!["README.md", "src/main.rs", "src/nested/deep.rs"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn walk_files_respects_limit() {
        let root = std::env::temp_dir().join(format!("pi-walk-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for index in 0..10 {
            std::fs::write(root.join(format!("f{index}.txt")), "x").unwrap();
        }

        let mut out = Vec::new();
        walk_files(&root, &root, &mut out, 3);
        assert_eq!(out.len(), 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unique_trash_path_never_clobbers_existing_files() {
        let trash = std::env::temp_dir().join(format!("pi-trash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&trash);
        std::fs::create_dir_all(&trash).unwrap();

        let target = unique_trash_path(&trash, "session.jsonl");
        assert_eq!(target, trash.join("session.jsonl"));

        std::fs::write(&target, "one").unwrap();
        let second = unique_trash_path(&trash, "session.jsonl");
        assert_eq!(second, trash.join("session 1.jsonl"));

        std::fs::write(&second, "two").unwrap();
        let third = unique_trash_path(&trash, "session.jsonl");
        assert_eq!(third, trash.join("session 2.jsonl"));
        assert_ne!(third, second);

        let _ = std::fs::remove_dir_all(&trash);
    }

    #[test]
    fn trash_into_moves_the_transcript_and_keeps_both_copies_recoverable() {
        let base = std::env::temp_dir().join(format!("pi-trash-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let trash = base.join("trash");
        std::fs::create_dir_all(&base).unwrap();

        let first = base.join("session.jsonl");
        std::fs::write(&first, "first").unwrap();
        let landed = trash_into(&trash, &first).unwrap();
        assert!(!first.exists(), "source must be gone after the move");
        assert_eq!(std::fs::read_to_string(&landed).unwrap(), "first");

        // A second delete with the same file name must not overwrite the first.
        let second = base.join("session.jsonl");
        std::fs::write(&second, "second").unwrap();
        let landed_again = trash_into(&trash, &second).unwrap();
        assert_ne!(landed, landed_again);
        assert_eq!(std::fs::read_to_string(&landed).unwrap(), "first");
        assert_eq!(std::fs::read_to_string(&landed_again).unwrap(), "second");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn delete_session_refuses_paths_outside_the_sessions_root() {
        let stray = std::env::temp_dir().join(format!("pi-stray-{}.jsonl", std::process::id()));
        std::fs::write(&stray, "x").unwrap();
        let error = delete_session(stray.to_string_lossy().to_string()).unwrap_err();
        assert!(error.contains("outside the sessions directory"), "{error}");
        assert!(stray.exists(), "must not delete files it refuses");
        let _ = std::fs::remove_file(&stray);
    }

    #[test]
    fn delete_session_refuses_non_session_files() {
        let root = match sessions::sessions_root() {
            Some(root) => root.join("--pi-desktop-guard-test--"),
            None => return,
        };
        std::fs::create_dir_all(&root).unwrap();
        let decoy = root.join("notes.txt");
        std::fs::write(&decoy, "x").unwrap();

        let error = delete_session(decoy.to_string_lossy().to_string()).unwrap_err();
        assert!(error.contains("non-session file"), "{error}");
        assert!(decoy.exists());

        let _ = std::fs::remove_file(&decoy);
        let _ = std::fs::remove_dir(&root);
    }
}

#[cfg(test)]
mod image_tests {
    use super::*;

    fn write_temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("pi-img-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn mime_recognises_common_image_types() {
        for (name, expect) in [
            ("a.PNG", Some("image/png")),
            ("a.jpg", Some("image/jpeg")),
            ("a.jpeg", Some("image/jpeg")),
            ("a.gif", Some("image/gif")),
            ("a.webp", Some("image/webp")),
            ("a.bmp", Some("image/bmp")),
            ("a.txt", None),
            ("a", None),
        ] {
            assert_eq!(mime_of(std::path::Path::new(name)), expect, "{name}");
        }
    }

    #[test]
    fn read_image_returns_bare_base64_and_data_url() {
        // 1x1 transparent PNG.
        let bytes: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        let path = write_temp("tiny.png", bytes);
        let value = read_image(path.to_string_lossy().to_string()).unwrap();

        assert_eq!(value["mimeType"], "image/png");
        assert_eq!(value["bytes"], bytes.len());
        let data = value["data"].as_str().unwrap();
        assert!(!data.starts_with("data:"), "pi wants bare base64");
        assert_eq!(value["dataUrl"], format!("data:image/png;base64,{data}"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn read_image_rejects_non_images_and_missing_files() {
        let text = write_temp("note.txt", b"hello");
        assert!(read_image(text.to_string_lossy().to_string())
            .unwrap_err()
            .contains("unsupported image type"));
        let _ = std::fs::remove_file(&text);

        assert!(read_image("/definitely/not/here.png".into())
            .unwrap_err()
            .contains("not a file"));
    }
}
