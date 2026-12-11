use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const HUD_WINDOW_LABEL: &str = "hud";
pub const DEFAULT_HUD_HOTKEY: &str = "Alt+Space";
#[allow(dead_code)]
pub const FALLBACK_HUD_HOTKEY: &str = "CommandOrControl+Shift+Space";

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
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
    }
}
