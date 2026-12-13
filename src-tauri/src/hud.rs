use crate::storage::app_data_dir;
use std::fs;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

pub const HUD_WINDOW_LABEL: &str = "hud";
#[cfg(target_os = "macos")]
pub const DEFAULT_HUD_HOTKEY: &str = "CommandOrControl+Shift+Space";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_HUD_HOTKEY: &str = "Alt+Space";
#[cfg(target_os = "macos")]
pub const FALLBACK_HUD_HOTKEY: &str = "Alt+Shift+Space";
#[cfg(not(target_os = "macos"))]
pub const FALLBACK_HUD_HOTKEY: &str = "CommandOrControl+Shift+Space";

fn hotkey_file() -> std::path::PathBuf {
    app_data_dir().join("hud-hotkey")
}

pub fn load_saved_hotkey() -> String {
    if let Ok(raw) = fs::read_to_string(hotkey_file()) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DEFAULT_HUD_HOTKEY.to_string()
}

pub fn save_hotkey(hotkey: &str) {
    let _ = fs::write(hotkey_file(), hotkey.trim());
}

pub fn register_initial_hotkey(app: &AppHandle) -> String {
    let preferred = load_saved_hotkey();
    let gs = app.global_shortcut();
    let mut candidates = vec![preferred.clone()];
    if preferred != DEFAULT_HUD_HOTKEY {
        candidates.push(DEFAULT_HUD_HOTKEY.to_string());
    }
    if preferred != FALLBACK_HUD_HOTKEY {
        candidates.push(FALLBACK_HUD_HOTKEY.to_string());
    }
    for cand in candidates {
        if gs.register(cand.as_str()).is_ok() {
            return cand;
        }
    }
    preferred
}

fn monitor_logical_bounds(app: &AppHandle) -> (f64, f64, f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let sf = mon.scale_factor().max(1.0);
        let pos = mon.position();
        let size = mon.size();
        return (
            pos.x as f64 / sf,
            pos.y as f64 / sf,
            size.width as f64 / sf,
            size.height as f64 / sf,
        );
    }
    (0.0, 0.0, 1920.0, 1080.0)
}

pub fn ensure_hud_window(app: &AppHandle) -> Option<(WebviewWindow, bool)> {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        return Some((win, false));
    }

    let (x, y, w, h) = monitor_logical_bounds(app);
    let builder = WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script("window.__TRASHEE_HUD__ = true;")
    .title("trashee HUD")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .position(x, y)
    .inner_size(w, h)
    .visible(true);

    #[cfg(target_os = "macos")]
    let builder = builder.visible_on_all_workspaces(true);

    match builder.build() {
        Ok(win) => Some((win, true)),
        Err(e) => {
            eprintln!("Failed to create HUD window: {e}");
            None
        }
    }
}

pub fn show_hud(app: &AppHandle) {
    let Some((win, just_created)) = ensure_hud_window(app) else {
        return;
    };
    let (x, y, w, h) = monitor_logical_bounds(app);
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_size(LogicalSize::new(w, h));
    let _ = win.show();
    let _ = win.set_focus();
    if !just_created {
        let _ = app.emit_to(HUD_WINDOW_LABEL, "hud:open", ());
    }
}

pub fn mark_hud_ready(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to(HUD_WINDOW_LABEL, "hud:open", ());
    }
}

pub fn toggle_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = app.emit_to(HUD_WINDOW_LABEL, "hud:close", ());
            return;
        }
    }
    show_hud(app);
}

pub fn hide_hud(app: &AppHandle) {
    if let Some(state) = app.try_state::<crate::AppState>() {
        state.set_window_visualizer(HUD_WINDOW_LABEL, false);
    }
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

pub fn switch_from_main(app: &AppHandle) {
    show_hud(app);
    if let Some(main_win) = app.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) {
        let _ = main_win.hide();
    }
}

pub fn open_main_from_hud(app: &AppHandle) {
    hide_hud(app);
    crate::tray::show_or_recreate_main_window(app);
}
