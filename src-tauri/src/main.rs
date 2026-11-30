#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::{fs, fs::OpenOptions, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::Mutex};
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

#[derive(Default)]
struct AppState { worker: Mutex<Option<Child>> }

const DEFAULT_CONFIG: &str = include_str!("../../config.example.json");

fn user_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
fn config_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(user_dir(app)?.join("config.json"))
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
            Some(_) => { *guard = None; Ok(false) }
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

#[tauri::command]
fn start_automation(app: tauri::AppHandle, state: tauri::State<AppState>, login: bool) -> Result<(), String> {
    if running(&state)? { return Err("이미 실행 중입니다.".into()); }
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
    // Tauri manages a platform-specific, architecture-matched Node sidecar.
    let node = app.path().resolve_external_bin("node").map_err(|e| e.to_string())?;
    if !script.is_file() || !node.is_file() || !browsers.is_dir() {
        return Err("실행 파일 또는 브라우저 리소스가 빠졌습니다. 완성된 앱 번들을 설치하세요.".into());
    }
    let log_file = base.join("orchestrator.log");
    let out = OpenOptions::new().create(true).append(true).open(&log_file).map_err(|e| e.to_string())?;
    let err = out.try_clone().map_err(|e| e.to_string())?;
    let mut command = Command::new(node);
    command.arg(script).current_dir(&base)
        .env("ORCHESTRATOR_CONFIG", &config_path)
        .env("PLAYWRIGHT_BROWSERS_PATH", browsers)
        .stdout(Stdio::from(out)).stderr(Stdio::from(err));
    if login { command.arg("--login"); }
    let child = command.spawn().map_err(|e| e.to_string())?;
    *state.worker.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

#[tauri::command]
fn stop_automation(state: tauri::State<AppState>) -> Result<(), String> {
    let mut guard = state.worker.lock().map_err(|e| e.to_string())?;
    if let Some(child) = guard.as_mut() {
        #[cfg(unix)] unsafe {
            // Send SIGINT so the Node runner can stop between turns and close Chromium cleanly.
            if libc::kill(child.id() as i32, libc::SIGINT) != 0 {
                return Err("중지 신호 전달에 실패했습니다.".into());
            }
        }
        #[cfg(not(unix))] { child.kill().map_err(|e| e.to_string())?; }
    }
    Ok(())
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
    let log = fs::read_to_string(dir.join("orchestrator.log")).unwrap_or_default();
    let lines: Vec<&str> = log.lines().rev().take(60).collect();
    let log = lines.into_iter().rev().collect::<Vec<&str>>().join("\n");
    Ok(json!({ "running": running(&state)?, "sessions": sessions, "log": log, "version": app.package_info().version.to_string() }))
}

fn main() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![load_config, save_config, start_automation, stop_automation, get_status, check_for_update, install_update])
        .run(tauri::generate_context!())
        .expect("error while running Chat Session Orchestrator");
}