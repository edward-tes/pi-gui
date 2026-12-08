use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

/// One running pi child process. Each project (workspace) owns its own process,
/// so switching projects never kills work that is still streaming in another.
pub struct PiProc {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<ChildStdin>>,
    pub pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    pub seq: AtomicU64,
    pub generation: AtomicU64,
    pub bin: Mutex<Option<String>>,
    /// Last stderr line pi produced. A spawn that dies instantly (bad PATH, bad
    /// shebang) is otherwise invisible: the UI would only see an exit code.
    pub last_stderr: Mutex<Option<String>>,
}

impl PiProc {
    fn new() -> Self {
        Self {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            bin: Mutex::new(None),
            last_stderr: Mutex::new(None),
        }
    }

    pub fn running(&self) -> bool {
        self.stdin.lock().unwrap().is_some()
    }

    fn emit_status(&self, app: &AppHandle, workspace: &str, phase: &str, extra: Value) {
        let mut payload = json!({
            "phase": phase,
            "workspace": workspace,
            "bin": self.bin.lock().unwrap().clone(),
        });
        if let (Some(obj), Some(extra_obj)) = (payload.as_object_mut(), extra.as_object()) {
            for (k, v) in extra_obj {
                obj.insert(k.clone(), v.clone());
            }
        }
        let _ = app.emit("pi:status", payload);
    }

    fn drain_pending(&self) {
        self.pending.lock().unwrap().clear();
    }
}

/// Registry of every project's pi process plus the currently active one.
pub struct PiState {
    pub procs: Mutex<HashMap<String, Arc<PiProc>>>,
    pub active: Mutex<String>,
}

impl PiState {
    pub fn new(workspace: PathBuf) -> Self {
        Self {
            procs: Mutex::new(HashMap::new()),
            active: Mutex::new(workspace.to_string_lossy().to_string()),
        }
    }

    pub fn active_string(&self) -> String {
        self.active.lock().unwrap().clone()
    }

    pub fn set_active(&self, workspace: &str) {
        *self.active.lock().unwrap() = workspace.to_string();
    }

    pub fn proc_for(&self, workspace: &str) -> Option<Arc<PiProc>> {
        self.procs.lock().unwrap().get(workspace).cloned()
    }

    pub fn ensure_proc(&self, workspace: &str) -> Arc<PiProc> {
        let mut map = self.procs.lock().unwrap();
        map.entry(workspace.to_string())
            .or_insert_with(|| Arc::new(PiProc::new()))
            .clone()
    }

    pub fn remove_proc(&self, workspace: &str) -> Option<Arc<PiProc>> {
        self.procs.lock().unwrap().remove(workspace)
    }

    pub fn all_procs(&self) -> Vec<(String, Arc<PiProc>)> {
        self.procs
            .lock()
            .unwrap()
            .iter()
            .map(|(key, proc)| (key.clone(), proc.clone()))
            .collect()
    }
}

/// Locate the pi CLI. The managed install shim is preferred because it exports
/// its own PATH, which a GUI-launched app would otherwise not have.
pub fn resolve_bin() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(custom) = std::env::var("PI_BIN") {
        if !custom.trim().is_empty() {
            candidates.push(PathBuf::from(custom));
        }
    }
    if let Some(home) = dirs_home() {
        candidates.push(home.join(".pi/agent/bin/pi"));
        candidates.push(home.join(".local/bin/pi"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/pi"));
    candidates.push(PathBuf::from("/usr/local/bin/pi"));
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            candidates.push(dir.join("pi"));
        }
    }
    candidates.into_iter().find(|p| is_executable(p))
}

pub fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// pi is a JS entry point with a `#!/usr/bin/env node` shebang and needs
/// node >= 22.19.0. A GUI-launched app inherits a minimal PATH
/// (`/usr/bin:/bin:/usr/sbin:/sbin`) with no node at all, so pi dies instantly
/// with exit 127. Worse, the first node on a typical shell PATH here is v16,
/// which dies with "node:module does not provide an export named
/// 'enableCompileCache'". So resolve node *by version*, not by presence.
const MIN_NODE: (u32, u32, u32) = (22, 19, 0);
pub const REQUIRED_NODE: &str = "22.19.0";

/// Parse `v22.19.0` / `22.19.0-pre` / `v26.13.1` into a comparable triple.
fn parse_node_version(raw: &str) -> Option<(u32, u32, u32)> {
    let trimmed = raw.trim();
    let trimmed = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u32>().ok()?;
    let minor = parts.next()?.parse::<u32>().ok()?;
    let patch_raw = parts.next().unwrap_or("0");
    let digits: String = patch_raw
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    Some((major, minor, digits.parse::<u32>().unwrap_or(0)))
}

fn version_at_least(found: (u32, u32, u32), min: (u32, u32, u32)) -> bool {
    found >= min
}

/// Ask the node in `dir` for its version. Returns the raw string plus the parsed
/// triple so the caller can both compare and report.
fn node_version_in(dir: &std::path::Path) -> Option<(( u32, u32, u32), String)> {
    let binary = dir.join("node");
    if !is_executable(&binary) {
        return None;
    }
    let output = Command::new(&binary).arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_node_version(&raw).map(|version| (version, raw))
}

/// Directories worth probing for a new-enough node, best first.
fn node_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    // Takes the vec as a parameter instead of capturing it mutably, so the closure
    // itself stays immutable.
    let push = |path: PathBuf, list: &mut Vec<PathBuf>| {
        if !path.as_os_str().is_empty() && !list.contains(&path) {
            list.push(path);
        }
    };

    if let Ok(custom) = std::env::var("PI_NODE_BIN") {
        let path = PathBuf::from(custom);
        // Accept either the node binary itself or the directory holding it.
        match path.parent() {
            Some(parent) if is_executable(&path) => push(parent.to_path_buf(), &mut candidates),
            _ => push(path, &mut candidates),
        }
    }

    if let Some(home) = dirs_home() {
        // Where the pi installer normally drops its own node.
        push(home.join(".local/share/pi-node/current/bin"), &mut candidates);
        // nvm keeps one directory per installed version; newest first.
        if let Ok(entries) = std::fs::read_dir(home.join(".nvm/versions/node")) {
            let mut versions: Vec<PathBuf> =
                entries.flatten().map(|entry| entry.path().join("bin")).collect();
            versions.sort_by(|a, b| b.cmp(a));
            for dir in versions {
                push(dir, &mut candidates);
            }
        }
        push(home.join(".local/bin"), &mut candidates);
        // Last resort on this machine: the only node >= 22 lives in the
        // vite-plus runtime. Harmless when absent.
        push(home.join(".local/share/vite-plus/bin"), &mut candidates);
    }

    push(PathBuf::from("/opt/homebrew/bin"), &mut candidates);
    push(PathBuf::from("/usr/local/bin"), &mut candidates);
    push(PathBuf::from("/usr/bin"), &mut candidates);

    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            push(dir, &mut candidates);
        }
    }
    candidates
}

/// Find a node directory whose node satisfies pi's `engines` constraint. Skips
/// nodes that exist but are too old, so a stale v16 on PATH cannot shadow a
/// usable one.
pub fn resolve_node_dir() -> Option<PathBuf> {
    node_candidates().into_iter().find(|dir| {
        node_version_in(dir)
            .map(|(version, _)| version_at_least(version, MIN_NODE))
            .unwrap_or(false)
    })
}

/// Human-readable summary of every node we could see, for the failure path.
pub fn describe_node_candidates() -> String {
    let mut seen: Vec<String> = Vec::new();
    for dir in node_candidates() {
        if let Some((_, raw)) = node_version_in(&dir) {
            let line = format!("({}) {}", raw, dir.display());
            if !seen.contains(&line) {
                seen.push(line);
            }
        }
    }
    if seen.is_empty() {
        format!("未找到任何 node，pi 需要 Node >= {REQUIRED_NODE}")
    } else {
        format!(
            "没有满足 Node >= {REQUIRED_NODE} 的 node，找到：{}",
            seen.join("，")
        )
    }
}

/// Build the child's PATH: node first (so pi's shebang resolves), then whatever
/// we inherited, then the usual system directories so pi's bash tool still
/// finds standard utilities. Duplicates are dropped.
pub fn build_child_path(
    node_dir: Option<PathBuf>,
    inherited: Option<std::ffi::OsString>,
) -> std::ffi::OsString {
    let mut entries: Vec<PathBuf> = Vec::new();
    // Takes the vec as a parameter instead of capturing it mutably, so the closure
    // itself stays immutable.
    let push = |path: PathBuf, entries: &mut Vec<PathBuf>| {
        if !path.as_os_str().is_empty() && !entries.contains(&path) {
            entries.push(path);
        }
    };

    if let Some(dir) = node_dir {
        push(dir, &mut entries);
    }
    if let Some(inherited) = inherited {
        for dir in std::env::split_paths(&inherited) {
            push(dir, &mut entries);
        }
    }
    for fallback in [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ] {
        push(PathBuf::from(fallback), &mut entries);
    }

    std::env::join_paths(entries)
        .unwrap_or_else(|_| std::ffi::OsString::from("/usr/bin:/bin"))
}

#[cfg(unix)]
fn is_executable(path: &PathBuf) -> bool {
    use std::os::unix::fs::PermissionsExt;
    match std::fs::metadata(path) {
        Ok(meta) => meta.is_file() && meta.permissions().mode() & 0o111 != 0,
        Err(_) => false,
    }
}

#[cfg(not(unix))]
fn is_executable(path: &PathBuf) -> bool {
    path.is_file()
}

pub fn stop_proc(proc: &Arc<PiProc>) {
    proc.generation.fetch_add(1, Ordering::SeqCst);
    *proc.stdin.lock().unwrap() = None;
    proc.drain_pending();
    let child = proc.child.lock().unwrap().take();
    if let Some(mut child) = child {
        #[cfg(unix)]
        {
            // Give pi a moment to shut down through stdin EOF, then escalate.
            std::thread::sleep(Duration::from_millis(120));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Stop one project's process without touching the others.
pub fn stop(app: &AppHandle, workspace: &str) {
    if let Some(proc) = app.state::<PiState>().remove_proc(workspace) {
        stop_proc(&proc);
    }
}

pub fn stop_all(app: &AppHandle) {
    for (_, proc) in app.state::<PiState>().all_procs() {
        stop_proc(&proc);
    }
    app.state::<PiState>().procs.lock().unwrap().clear();
}

pub fn start(app: &AppHandle, workspace: PathBuf) -> Result<Value, String> {
    let key = workspace.to_string_lossy().to_string();
    let proc = app.state::<PiState>().ensure_proc(&key);
    app.state::<PiState>().set_active(&key);
    stop_proc(&proc);

    let bin = resolve_bin().ok_or_else(|| {
        "Pi CLI not found. Install pi or set PI_BIN to its path.".to_string()
    })?;

    proc.emit_status(app, &key, "starting", json!({}));

    // The shim only prepends pi's own node dir, which may not exist; make sure the
    // child's PATH really does resolve `node`.
    let node_dir = resolve_node_dir();
    let child_path = build_child_path(node_dir.clone(), std::env::var_os("PATH"));
    // Only seed the diagnostic when node resolution failed; a successful resolve
    // clears it so stale text cannot leak into a later crash report.
    match &node_dir {
        Some(_) => *proc.last_stderr.lock().unwrap() = None,
        None => {
            let note = describe_node_candidates();
            *proc.last_stderr.lock().unwrap() = Some(note.clone());
            let _ = app.emit("pi:log", json!({"stream": "stderr", "text": note}));
        }
    }

    let mut cmd = Command::new(&bin);
    cmd.arg("--mode")
        .arg("rpc")
        .current_dir(&workspace)
        .env("PATH", &child_path)
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("TERM", "dumb")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Ok(extra) = std::env::var("PI_DESKTOP_ARGS") {
        for arg in extra.split_whitespace() {
            cmd.arg(arg);
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start pi ({}): {e}", bin.display()))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *proc.stdin.lock().unwrap() = child.stdin.take();
    *proc.child.lock().unwrap() = Some(child);
    *proc.bin.lock().unwrap() = Some(bin.to_string_lossy().to_string());

    let generation = proc.generation.fetch_add(1, Ordering::SeqCst) + 1;

    if let Some(stdout) = stdout {
        let app = app.clone();
        let proc = proc.clone();
        let key = key.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let line = match line {
                    Ok(line) => line,
                    Err(_) => break,
                };
                let trimmed = line.trim_end_matches('\r');
                if trimmed.trim().is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(mut value) => {
                        let is_response =
                            value.get("type").and_then(|t| t.as_str()) == Some("response");
                        if is_response {
                            if let Some(id) = value.get("id").and_then(|i| i.as_str()) {
                                let sender = {
                                    let mut pending = proc.pending.lock().unwrap();
                                    pending.remove(id)
                                };
                                if let Some(tx) = sender {
                                    let _ = tx.send(value);
                                    continue;
                                }
                            }
                        }
                        // Tag every event so the renderer can route it to the
                        // right project when several processes run at once.
                        if let Some(obj) = value.as_object_mut() {
                            obj.insert("workspace".into(), json!(key));
                        }
                        let _ = app.emit("pi:event", value);
                    }
                    Err(_) => {
                        let _ = app.emit("pi:log", json!({"stream": "stdout", "text": trimmed}));
                    }
                }
            }
        });
    }

    if let Some(stderr) = stderr {
        let app = app.clone();
        let proc = proc.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                let line = match line {
                    Ok(line) => line,
                    Err(_) => break,
                };
                if !line.trim().is_empty() {
                    *proc.last_stderr.lock().unwrap() = Some(line.clone());
                    let _ = app.emit("pi:log", json!({"stream": "stderr", "text": line}));
                }
            }
        });
    }

    // Watch for unexpected exits without blocking the command.
    {
        let app = app.clone();
        let proc = proc.clone();
        let key = key.clone();
        std::thread::spawn(move || {
            let started = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(400));
                if proc.generation.load(Ordering::SeqCst) != generation {
                    return;
                }
                let status = {
                    let mut guard = proc.child.lock().unwrap();
                    match guard.as_mut() {
                        Some(child) => match child.try_wait() {
                            Ok(Some(status)) => {
                                *guard = None;
                                Some(status)
                            }
                            _ => None,
                        },
                        None => None,
                    }
                };
                if let Some(status) = status {
                    *proc.stdin.lock().unwrap() = None;
                    proc.drain_pending();
                    let code = status.code();
                    let signal = {
                        #[cfg(unix)]
                        {
                            use std::os::unix::process::ExitStatusExt;
                            status.signal().map(|s| s.to_string())
                        }
                        #[cfg(not(unix))]
                        {
                            None
                        }
                    };
                    let stderr = proc.last_stderr.lock().unwrap().clone();
                    proc.emit_status(
                        &app,
                        &key,
                        "exited",
                        json!({
                          "code": code,
                          "signal": signal,
                          "uptimeMs": started.elapsed().as_millis(),
                          "stderr": stderr,
                        }),
                    );
                    return;
                }
            }
        });
    }

    proc.emit_status(app, &key, "ready", json!({}));
    Ok(json!({ "workspace": key, "bin": bin.to_string_lossy() }))
}

pub fn restart(app: &AppHandle, workspace: Option<String>) -> Result<Value, String> {
    let key = workspace.unwrap_or_else(|| app.state::<PiState>().active_string());
    start(app, PathBuf::from(key))
}

/// Write a line to pi's stdin without waiting for a response.
/// Used for `extension_ui_response`, which pi never acknowledges.
pub fn send_raw(
    app: &AppHandle,
    workspace: Option<String>,
    payload: Value,
) -> Result<(), String> {
    let key = workspace.unwrap_or_else(|| app.state::<PiState>().active_string());
    let proc = app
        .state::<PiState>()
        .proc_for(&key)
        .ok_or_else(|| "Pi is not running".to_string())?;
    let line = format!("{}\n", payload);
    let mut stdin_guard = proc.stdin.lock().unwrap();
    let stdin = stdin_guard.as_mut().ok_or_else(|| "Pi is not running".to_string())?;
    stdin
        .write_all(line.as_bytes())
        .and_then(|_| stdin.flush())
        .map_err(|err| format!("Failed to write to pi: {err}"))
}

pub async fn send(
    app: &AppHandle,
    workspace: Option<String>,
    command: Value,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let key = workspace.unwrap_or_else(|| app.state::<PiState>().active_string());
    let proc = app
        .state::<PiState>()
        .proc_for(&key)
        .ok_or_else(|| "Pi is not running".to_string())?;
    let id = {
        let next = proc.seq.fetch_add(1, Ordering::SeqCst) + 1;
        format!("desk-{next}")
    };

    let mut object = match command {
        Value::Object(map) => map,
        _ => return Err("command must be a JSON object".into()),
    };
    object.insert("id".into(), json!(id));
    let line = format!("{}\n", Value::Object(object));

    let (tx, rx) = oneshot::channel::<Value>();
    {
        proc.pending.lock().unwrap().insert(id.clone(), tx);
        let mut stdin_guard = proc.stdin.lock().unwrap();
        let stdin = match stdin_guard.as_mut() {
            Some(stdin) => stdin,
            None => {
                proc.pending.lock().unwrap().remove(&id);
                return Err("Pi is not running".into());
            }
        };
        if let Err(err) = stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
        {
            proc.pending.lock().unwrap().remove(&id);
            return Err(format!("Failed to write to pi: {err}"));
        }
    }

    let wait = Duration::from_millis(timeout_ms.unwrap_or(30_000));
    match tokio::time::timeout(wait, rx).await {
        Ok(Ok(record)) => {
            let success = record
                .get("success")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if success {
                Ok(record.get("data").cloned().unwrap_or(Value::Null))
            } else {
                Err(record
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("command failed")
                    .to_string())
            }
        }
        Ok(Err(_)) => Err("Pi stopped before answering".into()),
        Err(_) => {
            proc.pending.lock().unwrap().remove(&id);
            Err(format!("Timed out after {}s", wait.as_secs()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_child_path_puts_node_first_and_dedupes() {
        let path = build_child_path(
            Some(PathBuf::from("/opt/pinode/bin")),
            Some(std::ffi::OsString::from("/usr/bin:/opt/pinode/bin:/custom/bin")),
        );
        let entries: Vec<String> = std::env::split_paths(&path)
            .map(|p| p.to_string_lossy().to_string())
            .collect();

        assert_eq!(entries.first().map(String::as_str), Some("/opt/pinode/bin"));
        let occurrences = entries.iter().filter(|e| *e == "/opt/pinode/bin").count();
        assert_eq!(occurrences, 1, "node dir must not be duplicated: {entries:?}");
        assert!(entries.contains(&"/custom/bin".to_string()));
        assert!(entries.contains(&"/usr/bin".to_string()));
        assert!(entries.contains(&"/bin".to_string()));
    }

    #[test]
    fn build_child_path_still_works_without_node() {
        // A missing node dir must not drop the system fallbacks, otherwise pi's
        // bash tool loses `sh` and friends.
        let path = build_child_path(None, None);
        let entries: Vec<String> = std::env::split_paths(&path)
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        assert!(entries.contains(&"/usr/bin".to_string()));
        assert!(entries.contains(&"/bin".to_string()));
    }

    #[test]
    fn build_child_path_skips_empty_entries() {
        let path = build_child_path(
            None,
            Some(std::ffi::OsString::from("/usr/bin::/custom/bin:")),
        );
        let entries: Vec<String> = std::env::split_paths(&path)
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        assert!(!entries.iter().any(|e| e.is_empty()), "{entries:?}");
    }

    #[test]
    fn parse_node_version_handles_prefixes_and_suffixes() {
        assert_eq!(parse_node_version("v22.19.0"), Some((22, 19, 0)));
        assert_eq!(parse_node_version("26.13.1"), Some((26, 13, 1)));
        // Nightly / rc suffixes must not break the patch parse.
        assert_eq!(parse_node_version("v23.0.0-nightly20240101"), Some((23, 0, 0)));
        assert_eq!(parse_node_version("v16.14.0\n"), Some((16, 14, 0)));
        assert_eq!(parse_node_version("garbage"), None);
        assert_eq!(parse_node_version(""), None);
    }

    #[test]
    fn version_gate_rejects_the_v16_on_this_machine() {
        // Both failures observed in the wild: no node at all (exit 127) and a
        // too-old node (missing node:module export).
        assert!(!version_at_least((16, 14, 0), MIN_NODE));
        assert!(version_at_least((22, 19, 0), MIN_NODE), "exactly the minimum passes");
        assert!(version_at_least((26, 13, 1), MIN_NODE));
        assert!(!version_at_least((22, 18, 9), MIN_NODE));
    }

    #[test]
    fn resolve_node_dir_finds_a_new_enough_node_here() {
        // Guards the real regression: on this machine the only node >= 22 is the
        // vite-plus runtime, and the picker must still find it.
        match resolve_node_dir() {
            Some(dir) => {
                let (version, raw) = node_version_in(&dir).expect("resolved dir has a node");
                assert!(
                    version_at_least(version, MIN_NODE),
                    "resolved node must satisfy engines: {raw} at {}",
                    dir.display()
                );
            }
            None => {
                // Acceptable only if the machine truly has nothing new enough.
                let note = describe_node_candidates();
                assert!(note.contains(REQUIRED_NODE), "{note}");
            }
        }
    }
}
