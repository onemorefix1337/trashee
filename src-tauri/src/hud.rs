use crate::storage::app_data_dir;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

pub const HUD_WINDOW_LABEL: &str = "hud";
static HUD_FROM_MAIN: AtomicBool = AtomicBool::new(false);
// 0 = browse, 1 = stage, 2 = ambient (fullscreen)
static LAST_HUD_VIEW: AtomicU8 = AtomicU8::new(0);

pub fn set_opened_from_main(val: bool) {
    HUD_FROM_MAIN.store(val, Ordering::SeqCst);
}

pub fn set_last_view(view: &str) {
    let code = match view {
        "ambient" => 2,
        "stage" => 1,
        _ => 0,
    };
    LAST_HUD_VIEW.store(code, Ordering::SeqCst);
}

pub fn last_view() -> &'static str {
    match LAST_HUD_VIEW.load(Ordering::SeqCst) {
        2 => "ambient",
        1 => "stage",
        _ => "browse",
    }
}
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

#[cfg(target_os = "macos")]
fn monitor_safe_insets(app: &AppHandle) -> (f64, f64, f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let sf = mon.scale_factor().max(1.0);
        let pos = mon.position();
        let size = mon.size();
        let wa = mon.work_area();
        let top = ((wa.position.y - pos.y).max(0) as f64) / sf;
        let left = ((wa.position.x - pos.x).max(0) as f64) / sf;
        let right = (((pos.x + size.width as i32) - (wa.position.x + wa.size.width as i32))
            .max(0) as f64)
            / sf;
        let bottom = (((pos.y + size.height as i32) - (wa.position.y + wa.size.height as i32))
            .max(0) as f64)
            / sf;
        return (top, right, bottom, left);
    }
    (0.0, 0.0, 0.0, 0.0)
}

#[cfg(not(target_os = "macos"))]
fn monitor_safe_insets(_app: &AppHandle) -> (f64, f64, f64, f64) {
    (0.0, 0.0, 0.0, 0.0)
}

fn hud_safe_insets_script(app: &AppHandle) -> String {
    let (top, right, bottom, left) = monitor_safe_insets(app);
    format!(
        "(function(){{\
           var apply = function(){{\
             var r = document.documentElement;\
             if (!r) return;\
             r.style.setProperty('--hud-safe-top', '{top:.1}px');\
             r.style.setProperty('--hud-safe-right', '{right:.1}px');\
             r.style.setProperty('--hud-safe-bottom', '{bottom:.1}px');\
             r.style.setProperty('--hud-safe-left', '{left:.1}px');\
           }};\
           apply();\
           if (!document.documentElement) document.addEventListener('DOMContentLoaded', apply, {{ once: true }});\
         }})();"
    )
}

pub fn ensure_hud_window(app: &AppHandle) -> Option<(WebviewWindow, bool)> {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        return Some((win, false));
    }

    let (x, y, w, h) = monitor_logical_bounds(app);
    let init_script = format!("window.__TRASHEE_HUD__ = true; {}", hud_safe_insets_script(app));
    let builder = WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script(&init_script)
    .title("trashee HUD")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .position(x, y)
    .inner_size(w, h)
    .visible(false)
    .browser_accelerator_keys(false)
    .zoom_hotkeys_enabled(false)
    .disable_drag_drop_handler();

    #[cfg(target_os = "macos")]
    let builder = builder
        .allow_link_preview(false)
        .visible_on_all_workspaces(true);

    match builder.build() {
        Ok(win) => {
            crate::tray::harden_webview(&win);
            Some((win, true))
        }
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
    let _ = win.eval(&hud_safe_insets_script(app));
    if !just_created {
        let _ = app.emit_to(HUD_WINDOW_LABEL, "hud:open", ());
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn mark_hud_ready(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let (x, y, w, h) = monitor_logical_bounds(app);
        let _ = win.set_position(LogicalPosition::new(x, y));
        let _ = win.set_size(LogicalSize::new(w, h));
        let _ = win.eval(&hud_safe_insets_script(app));
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to(HUD_WINDOW_LABEL, "hud:open", ());
    }
}

pub fn toggle_hud(app: &AppHandle) {
    if let Some(ov) = app.get_webview_window(crate::update_overlay::UPDATE_OVERLAY_LABEL) {
        if ov.is_visible().unwrap_or(false) {
            return;
        }
    }
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let accent = crate::update_overlay::last_accent();
            let view = last_view();
            if HUD_FROM_MAIN.swap(false, Ordering::SeqCst) {
                let mode = if view == "ambient" { "to-window" } else { "from-hud" };
                crate::update_overlay::launch_update_overlay(app, mode, view, accent);
                return;
            }
            crate::update_overlay::launch_update_overlay(app, "dissolve-space", view, accent);
            return;
        }
    }
    if let Some(main_win) = app.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) {
        if main_win.is_visible().unwrap_or(false)
            && main_win.is_focused().unwrap_or(false)
            && !main_win.is_minimized().unwrap_or(false)
        {
            HUD_FROM_MAIN.store(true, Ordering::SeqCst);
            let accent = crate::update_overlay::last_accent();
            let view = last_view();
            let mode = if view == "ambient" { "to-fullscreen" } else { "to-hud" };
            crate::update_overlay::launch_update_overlay(app, mode, view, accent);
            return;
        }
    }
    HUD_FROM_MAIN.store(false, Ordering::SeqCst);
    show_hud(app);
}

pub fn hide_hud(app: &AppHandle) {
    HUD_FROM_MAIN.store(false, Ordering::SeqCst);
    if let Some(state) = app.try_state::<crate::AppState>() {
        state.set_window_visualizer(HUD_WINDOW_LABEL, false);
    }
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

pub fn switch_from_main(app: &AppHandle) {
    HUD_FROM_MAIN.store(true, Ordering::SeqCst);
    show_hud(app);
    if let Some(main_win) = app.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) {
        let _ = main_win.hide();
    }
}

pub fn open_main_from_hud(app: &AppHandle) {
    HUD_FROM_MAIN.store(false, Ordering::SeqCst);
    hide_hud(app);
    crate::tray::show_or_recreate_main_window(app);
}
