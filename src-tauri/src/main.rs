#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::{fs, fs::OpenOptions, io::{Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::Mutex, thread, time::{Duration, Instant}};
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

#[derive(Default)]
struct AppState { worker: Mutex<Option<Child>>, awake: Mutex<Option<Child>> }

const DEFAULT_CONFIG: &str = include_str!("../../config.example.json");

fn user_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
fn config_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(user_dir(app)?.join("config.json"))
}
fn append_runtime_log(app: &tauri::AppHandle, message: &str) {
    if let Ok(path) = user_dir(app).map(|dir| dir.join("orchestrator.log")) {
        if let Ok(mut log) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(log, "[앱] {message}");
        }
    }
}
fn ensure_config(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let target = config_file(app)?;
    if !target.exists() {
        fs::write(&target, DEFAULT_CONFIG).map_err(|e| e.to_string())?;
    }
    Ok(target)
}
fn read_json(path: &Path) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}
fn atomic_write(path: &Path, value: &Value) -> Result<(), String> {
    let payload = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}
fn running(state: &AppState) -> Result<bool, String> {
    let mut guard = state.worker.lock().map_err(|e| e.to_string())?;
    match guard.as_mut() {
        None => Ok(false),
        Some(child) => match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => {
                *guard = None;
                if let Ok(mut awake) = state.awake.lock() {
                    if let Some(mut child) = awake.take() { let _ = child.kill(); let _ = child.wait(); }
                }
                Ok(false)
            }
            None => Ok(true),
        },
    }
}

#[tauri::command]
fn load_config(app: tauri::AppHandle) -> Result<Value, String> {
    read_json(&ensure_config(&app)?)
}
#[tauri::command]
fn save_config(app: tauri::AppHandle, state: tauri::State<AppState>, config: Value) -> Result<(), String> {
    if running(&state)? { return Err("실행 중에는 설정을 바꿀 수 없습니다. 먼저 중지하세요.".into()); }
    let branches = config.get("branches").and_then(Value::as_array).ok_or("브랜치 정보가 없습니다.")?;
    if branches.len() != 4 { return Err("브랜치는 정확히 4개여야 합니다.".into()); }
    // Project URLs are checked again by the JS runner immediately before sending any message.
    for branch in branches {
        let url = branch.get("projectUrl").and_then(Value::as_str).unwrap_or("");
        if !url.starts_with("https://chatgpt.com/") && !url.contains("REPLACE_ME") {
            return Err("프로젝트 URL은 https://chatgpt.com/ 주소여야 합니다.".into());
        }
    }
    atomic_write(&config_file(&app)?, &config)
}

fn start_worker(app: &tauri::AppHandle, state: &AppState, login: bool) -> Result<(), String> {
    if running(state)? { return Err("이미 실행 중입니다.".into()); }
    let config_path = ensure_config(&app)?;
    let config = read_json(&config_path)?;
    if !login {
        let branches = config.get("branches").and_then(Value::as_array).ok_or("설정 오류")?;
        if branches.len() != 4 || branches.iter().any(|b| b.get("projectUrl").and_then(Value::as_str)
           .unwrap_or("").contains("REPLACE_ME")) {
            return Err("자동화 시작 전 ChatGPT 프로젝트 주소를 저장하세요.".into());
        }
    }
    let base = user_dir(&app)?;
    let resource = app.path().resource_dir().map_err(|e| e.to_string())?;
    let script = resource.join("resources/runner/src/index.js");
    let browsers = resource.join("resources/browsers");
    let node_libs = resource.join("resources/node-lib");
    // Tauri manages a platform-specific, architecture-matched Node sidecar.
    let node = app.path().resolve_external_bin("node").map_err(|e| e.to_string())?;
    if !script.is_file() || !node.is_file() {
        return Err("실행 파일 또는 자동화 코드가 빠졌습니다. 완성된 앱 번들을 설치하세요.".into());
    }
    let log_file = base.join("orchestrator.log");
    let node_display = node.display().to_string();
    let out = OpenOptions::new().create(true).append(true).open(&log_file).map_err(|e| e.to_string())?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    let mut command = Command::new(node);
    command.arg(script).current_dir(&base)
        .env("ORCHESTRATOR_CONFIG", &config_path)
        .stdout(Stdio::from(out)).stderr(Stdio::from(err));
    #[cfg(target_os = "macos")]
    if node_libs.is_dir() {
        let mut library_path = node_libs.into_os_string();
        if let Some(existing) = std::env::var_os("DYLD_LIBRARY_PATH") {
            library_path.push(":");
            library_path.push(existing);
        }
        command.env("DYLD_LIBRARY_PATH", library_path);
    }
    if browsers.is_dir() { command.env("PLAYWRIGHT_BROWSERS_PATH", browsers); }
    if login { command.arg("--login"); }
    let child = command.spawn().map_err(|e| e.to_string())?;
    append_runtime_log(&app, &format!("자동화 작업자 시작 (pid={}, node={node_display})", child.id()));
    #[cfg(target_os = "macos")]
    {
        // Keep the Mac awake while the unattended browser worker is alive; allow the display to sleep.
        let awake = Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &child.id().to_string()])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().ok();
        *state.awake.lock().map_err(|e| e.to_string())? = awake;
    }
    *state.worker.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

#[tauri::command]
fn start_automation(app: tauri::AppHandle, state: tauri::State<AppState>, login: bool) -> Result<(), String> {
    start_worker(&app, &state, login)
}

#[tauri::command]
fn stop_automation(state: tauri::State<AppState>) -> Result<(), String> {
    let mut guard = state.worker.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        stop_child(&mut child)?;
    }
    stop_awake(state.inner());
    Ok(())
}

fn stop_child(child: &mut Child) -> Result<(), String> {
    if child.try_wait().map_err(|e| e.to_string())?.is_some() { return Ok(()); }
    #[cfg(unix)] unsafe { let _ = libc::kill(child.id() as i32, libc::SIGINT); }
    #[cfg(not(unix))] { child.kill().map_err(|e| e.to_string())?; }

    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() { return Ok(()); }
        if Instant::now() >= deadline { break; }
        thread::sleep(Duration::from_millis(100));
    }
    child.kill().map_err(|e| e.to_string())?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
}

fn stop_awake(state: &AppState) {
    if let Ok(mut awake) = state.awake.lock() {
        if let Some(mut child) = awake.take() { let _ = child.kill(); let _ = child.wait(); }
    }
}

fn stop_worker(state: &AppState) {
    if let Ok(mut guard) = state.worker.lock() {
        if let Some(mut child) = guard.take() { let _ = stop_child(&mut child); }
    }
    stop_awake(state);
}

fn read_log_tail(path: &Path, max_lines: usize) -> String {
    let Ok(mut file) = fs::File::open(path) else { return String::new(); };
    let Ok(size) = file.metadata().map(|m| m.len()) else { return String::new(); };
    let start = size.saturating_sub(64 * 1024);
    if file.seek(SeekFrom::Start(start)).is_err() { return String::new(); }
    let mut bytes = Vec::new();
    if file.read_to_end(&mut bytes).is_err() { return String::new(); }
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text.lines().rev().take(max_lines).collect();
    lines.reverse();
    lines.join("\n")
}

#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    let updater = app.updater().map_err(|err| err.to_string())?;
    let checked = updater.check().await.map_err(|err| err.to_string())?;
    Ok(checked.map(|update| json!({
        "version": update.version.to_string(),
        "notes": update.body
    })))
}

#[tauri::command]
async fn install_update(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    // Do not replace a running app while the ChatGPT sessions are executing.
    if running(&state)? {
        return Err("4개 세션이 실행 중입니다. 중지 후 업데이트를 설치하세요.".into());
    }
    let checked = app.updater().map_err(|err| err.to_string())?
        .check().await.map_err(|err| err.to_string())?;
    let update = checked.ok_or("설치할 새 버전이 없습니다.")?;
    update.download_and_install(|_, _| {}, || {}).await.map_err(|err| err.to_string())?;
    app.restart();
}

#[tauri::command]
fn get_status(app: tauri::AppHandle, state: tauri::State<AppState>) -> Result<Value, String> {
    let dir = user_dir(&app)?;
    let sessions = read_json(&dir.join("state/session-state.json")).unwrap_or_else(|_| json!({}));
    let log = read_log_tail(&dir.join("orchestrator.log"), 60);
    let is_running = running(&state)?;
    let preventing_sleep = if is_running {
        state.awake.lock().ok().and_then(|mut guard| guard.as_mut().map(|child| child.try_wait().map(|result| result.is_none()).unwrap_or(false))).unwrap_or(false)
    } else { false };
    Ok(json!({ "running": is_running, "preventingSleep": preventing_sleep, "sessions": sessions, "log": log, "version": app.package_info().version.to_string() }))
}

fn main() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![load_config, save_config, start_automation, stop_automation, get_status, check_for_update, install_update])
        .setup(|app| {
            let app_handle = app.handle();
            let config = read_json(&ensure_config(&app_handle).map_err(std::io::Error::other)?)
                .map_err(std::io::Error::other)?;
            let auto_start = config.get("autoStart").and_then(Value::as_bool) == Some(true);
            append_runtime_log(&app_handle, &format!("앱 시작: 저장된 자동 시작 설정={auto_start}"));
            if auto_start {
                let state = app.state::<AppState>();
                if let Err(error) = start_worker(&app_handle, state.inner(), false) {
                    append_runtime_log(&app_handle, &format!("자동 시작 실패: {error}"));
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                stop_worker(&window.app_handle().state::<AppState>());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Chat Session Orchestrator");
}
