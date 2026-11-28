//! Speaker Visualizer — native shell.
//!
//! The UI is the web app in `../web`. This crate provides what a browser
//! can't: a menu-bar tray, a system-wide shortcut, API keys kept in the OS
//! keychain, and a CORS-free fetch for a small allow-list of data hosts.

use std::{sync::OnceLock, time::Duration};

use serde_json::Value;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

const KEYCHAIN_SERVICE: &str = "com.speaker.visualizer";
const KEYCHAIN_ACCOUNT: &str = "settings";

/// Hosts the webview may fetch through Rust. Everything else is refused.
const FETCH_HOSTS: &[&str] = &["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

// ── Settings: OS keychain, with a plain file fallback ─────────────────

fn keychain() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).map_err(|e| e.to_string())
}

fn fallback_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: AppHandle) -> Result<Option<Value>, String> {
    match keychain().and_then(|e| e.get_password().map_err(|err| err.to_string())) {
        Ok(json) => return Ok(serde_json::from_str(&json).ok()),
        Err(_) => {} // not stored yet, or keychain unavailable → try the file
    }
    let path = fallback_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).ok())
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Value) -> Result<bool, String> {
    if !settings.is_object() {
        return Err("settings must be an object".into());
    }
    let json = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
    match keychain().and_then(|e| e.set_password(&json).map_err(|err| err.to_string())) {
        Ok(()) => {
            // Remove any plaintext copy left from a previous fallback.
            if let Ok(path) = fallback_path(&app) {
                let _ = std::fs::remove_file(path);
            }
            Ok(true)
        }
        Err(err) => {
            eprintln!("keychain unavailable ({err}); writing settings file instead");
            std::fs::write(fallback_path(&app)?, json).map_err(|e| e.to_string())?;
            Ok(false)
        }
    }
}

// ── Network: allow-listed JSON fetch (no CORS in Rust) ────────────────

fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (SpeakerVisualizer)")
            .timeout(Duration::from_secs(12))
            .build()
            .expect("http client")
    })
}

#[tauri::command]
async fn fetch_json(url: String) -> Result<Value, String> {
    let parsed = url::Url::parse(&url).map_err(|_| "invalid URL".to_string())?;
    let host = parsed.host_str().unwrap_or_default();
    if parsed.scheme() != "https" || !FETCH_HOSTS.contains(&host) {
        return Err(format!("host not allowed: {host}"));
    }
    let res = http().get(parsed).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    res.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "invalid URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("only http(s) links can be opened".into());
    }
    app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|e| e.to_string())
}

// ── Window helpers ────────────────────────────────────────────────────

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn toggle_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            show_window(app);
        }
    }
}

fn toggle_listening(app: &AppHandle) {
    let _ = app.emit("toggle-listen", ());
}

fn toggle_shortcut() -> Shortcut {
    #[cfg(target_os = "macos")]
    let mods = Modifiers::SUPER | Modifiers::SHIFT;
    #[cfg(not(target_os = "macos"))]
    let mods = Modifiers::CONTROL | Modifiers::SHIFT;
    Shortcut::new(Some(mods), Code::KeyV)
}

// ── App ───────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shortcut = toggle_shortcut();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, event| {
                    if sc == &shortcut && event.state() == ShortcutState::Pressed {
                        show_window(app);
                        toggle_listening(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![load_settings, save_settings, fetch_json, open_external])
        .setup(move |app| {
            if let Err(err) = app.global_shortcut().register(shortcut) {
                eprintln!("global shortcut unavailable: {err}");
            }

            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_visible_on_all_workspaces(true);
            }

            let show = MenuItem::with_id(app, "show", "Show Stage", true, None::<&str>)?;
            let listen = MenuItem::with_id(app, "listen", "Toggle Listening", true, Some("CmdOrCtrl+Shift+V"))?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Speaker Visualizer", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &listen, &sep, &quit])?;

            TrayIconBuilder::with_id("main")
                .icon_templated(Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .tooltip("Speaker Visualizer")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_window(app),
                    "listen" => {
                        show_window(app);
                        toggle_listening(app);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        toggle_window(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        // Closing the window hides it to the tray; Quit lives in the tray menu.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Speaker Visualizer");

    app.run(|app, event| {
        // Clicking the Dock icon brings the hidden window back (macOS).
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            show_window(app);
        }
        let _ = (app, &event);
    });
}
