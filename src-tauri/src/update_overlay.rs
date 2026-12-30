use crate::storage::app_data_dir;
use crate::tray::MAIN_WINDOW_LABEL;
use serde::{Deserialize, Serialize};
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
};

pub const UPDATE_OVERLAY_LABEL: &str = "update_overlay";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateOverlayPayload {
    /// "real" (live download progress), "relaunch" (post-update bloom-in), or transition morph modes
    pub mode: String,
    pub version: String,
    pub from_rect: OverlayRect,
    pub safe_top: f64,
    pub safe_right: f64,
    pub accent: [u8; 3],
}

fn default_accent() -> [u8; 3] {
    [255, 132, 112]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JustUpdatedMarker {
    pub version: String,
    pub ts_ms: u64,
    #[serde(default = "default_accent")]
    pub accent: [u8; 3],
    #[serde(default)]
    pub resume_playback: bool,
    #[serde(default)]
    pub resume_position: f64,
}

static PENDING_PAYLOAD: Mutex<Option<UpdateOverlayPayload>> = Mutex::new(None);
static PENDING_UPDATE_INFO: Mutex<Option<(String, [u8; 3])>> = Mutex::new(None);
static LAST_ACCENT: Mutex<[u8; 3]> = Mutex::new([255, 132, 112]);
static REAL_OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);
static REAL_OVERLAY_DONE: AtomicBool = AtomicBool::new(false);

pub fn last_accent() -> [u8; 3] {
    *LAST_ACCENT.lock().unwrap()
}

pub fn is_real_overlay_active() -> bool {
    REAL_OVERLAY_ACTIVE.load(Ordering::SeqCst)
}

pub fn wait_for_real_overlay_exit(max_wait: Duration) {
    if !REAL_OVERLAY_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    let started = Instant::now();
    while !REAL_OVERLAY_DONE.load(Ordering::SeqCst) && started.elapsed() < max_wait {
        std::thread::sleep(Duration::from_millis(40));
    }
    REAL_OVERLAY_ACTIVE.store(false, Ordering::SeqCst);
}

fn just_updated_file() -> std::path::PathBuf {
    app_data_dir().join("just-updated.json")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn set_pending_update_info(version: &str, accent: [u8; 3]) {
    *PENDING_UPDATE_INFO.lock().unwrap() = Some((version.to_string(), accent));
}

pub fn mark_just_updated_for_exit(fallback_version: &str, resume_playback: bool, resume_position: f64) {
    let (version, accent) = PENDING_UPDATE_INFO
        .lock()
        .unwrap()
        .take()
        .unwrap_or_else(|| (fallback_version.to_string(), default_accent()));
    if version.is_empty() {
        return;
    }
    let marker = JustUpdatedMarker {
        version,
        ts_ms: now_ms(),
        accent,
        resume_playback,
        resume_position: resume_position.max(0.0),
    };
    if let Some(parent) = just_updated_file().parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&marker) {
        let _ = fs::write(just_updated_file(), json);
    }
}

pub fn has_just_updated_marker() -> bool {
    let Ok(raw) = fs::read_to_string(just_updated_file()) else {
        return false;
    };
    let Ok(marker) = serde_json::from_str::<JustUpdatedMarker>(&raw) else {
        return false;
    };
    let age_ms = now_ms().saturating_sub(marker.ts_ms);
    age_ms <= 5 * 60 * 1000 && !marker.version.is_empty()
}

pub fn consume_just_updated() -> Option<JustUpdatedMarker> {
    let path = just_updated_file();
    let raw = fs::read_to_string(&path).ok()?;
    let _ = fs::remove_file(&path);
    let marker: JustUpdatedMarker = serde_json::from_str(&raw).ok()?;
    let age_ms = now_ms().saturating_sub(marker.ts_ms);
    if age_ms <= 5 * 60 * 1000 && !marker.version.is_empty() {
        Some(marker)
    } else {
        None
    }
}

fn monitor_bounds_and_insets(app: &AppHandle) -> ((f64, f64, f64, f64), (f64, f64)) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let sf = mon.scale_factor().max(1.0);
        let pos = mon.position();
        let size = mon.size();
        let wa = mon.work_area();
        let top = ((wa.position.y - pos.y).max(0) as f64) / sf;
        let right = (((pos.x + size.width as i32) - (wa.position.x + wa.size.width as i32))
            .max(0) as f64)
            / sf;
        return (
            (
                pos.x as f64 / sf,
                pos.y as f64 / sf,
                size.width as f64 / sf,
                size.height as f64 / sf,
            ),
            (top, right),
        );
    }
    ((0.0, 0.0, 1440.0, 900.0), (24.0, 0.0))
}

fn main_window_logical_rect(app: &AppHandle, mon_x: f64, mon_y: f64, mon_w: f64, mon_h: f64) -> OverlayRect {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let sf = win.scale_factor().unwrap_or(1.0).max(1.0);
        if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
            let x = (pos.x as f64 / sf) - mon_x;
            let y = (pos.y as f64 / sf) - mon_y;
            let width = (size.width as f64 / sf).max(320.0);
            let height = (size.height as f64 / sf).max(240.0);
            return OverlayRect { x, y, width, height };
        }
    }
    let width = 1160.0_f64.min(mon_w * 0.85);
    let height = 760.0_f64.min(mon_h * 0.82);
    OverlayRect {
        x: (mon_w - width) * 0.5,
        y: (mon_h - height) * 0.5,
        width,
        height,
    }
}

pub fn launch_update_overlay(app: &AppHandle, mode: &str, version: &str, accent: [u8; 3]) {
    *LAST_ACCENT.lock().unwrap() = accent;
    if mode == "real" {
        if REAL_OVERLAY_ACTIVE.swap(true, Ordering::SeqCst) {
            // Already running a real update dissolve overlay; avoid restarting the animation.
            return;
        }
        REAL_OVERLAY_DONE.store(false, Ordering::SeqCst);
    }
    let ((mx, my, mw, mh), (safe_top, safe_right)) = monitor_bounds_and_insets(app);
    let from_rect = main_window_logical_rect(app, mx, my, mw, mh);
    let payload = UpdateOverlayPayload {
        mode: mode.to_string(),
        version: version.to_string(),
        from_rect,
        safe_top,
        safe_right,
        accent,
    };
    *PENDING_PAYLOAD.lock().unwrap() = Some(payload.clone());

    if let Some(existing) = app.get_webview_window(UPDATE_OVERLAY_LABEL) {
        let _ = existing.set_position(tauri::LogicalPosition::new(mx, my));
        let _ = existing.set_size(tauri::LogicalSize::new(mw, mh));
        let _ = existing.set_ignore_cursor_events(true);
        let _ = existing.show();
        let _ = app.emit_to(UPDATE_OVERLAY_LABEL, "update:overlay-start", payload);
        return;
    }

    let init_script = format!(
        "window.__TRASHEE_UPDATE_OVERLAY__ = true;\
         (function(){{\
           var apply = function(){{\
             var r = document.documentElement;\
             if (!r) return;\
             r.style.setProperty('--hud-safe-top', '{safe_top:.1}px');\
             r.style.setProperty('--hud-safe-right', '{safe_right:.1}px');\
           }};\
           apply();\
           if (!document.documentElement) document.addEventListener('DOMContentLoaded', apply, {{ once: true }});\
         }})();"
    );

    let builder = WebviewWindowBuilder::new(
        app,
        UPDATE_OVERLAY_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script(&init_script)
    .title("trashee update")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .position(mx, my)
    .inner_size(mw, mh)
    .visible(true)
    .focused(false)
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
            let _ = win.set_position(tauri::LogicalPosition::new(mx, my));
            let _ = win.set_size(tauri::LogicalSize::new(mw, mh));
            let _ = win.set_ignore_cursor_events(true);
            let _ = win.show();
        }
        Err(e) => {
            eprintln!("Failed to create update overlay window: {e}");
        }
    }
}

pub fn get_pending_payload() -> Option<UpdateOverlayPayload> {
    PENDING_PAYLOAD.lock().unwrap().clone()
}

pub fn close_update_overlay(app: &AppHandle) {
    REAL_OVERLAY_DONE.store(true, Ordering::SeqCst);
    REAL_OVERLAY_ACTIVE.store(false, Ordering::SeqCst);
    // Hide instead of destroy: calling win.destroy() mid-layer-commit crashes WebKit on macOS 27
    // (EXC_BAD_ACCESS in RemoteLayerTreeDrawingAreaProxyMac::didCommitLayerTree).
    if let Some(win) = app.get_webview_window(UPDATE_OVERLAY_LABEL) {
        let _ = win.hide();
    }
}

pub fn begin_main_dissolve(app: &AppHandle) {
    let _ = app.emit_to(MAIN_WINDOW_LABEL, "update:prepare-dissolve", ());
}

pub fn hide_main_for_update(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

pub fn show_main_after_update(app: &AppHandle, version: &str) {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "update:bloom-in", version.to_string());
    }
}

pub fn swap_to_fullscreen_hud(app: &AppHandle) {
    crate::hud::switch_from_main(app);
    if let Some(ov) = app.get_webview_window(UPDATE_OVERLAY_LABEL) {
        let _ = ov.set_always_on_top(true);
    }
}

pub fn begin_hud_exit(app: &AppHandle) {
    let _ = app.emit_to(crate::hud::HUD_WINDOW_LABEL, "hud:close", ());
}

pub fn swap_to_main_window(app: &AppHandle) {
    crate::hud::set_opened_from_main(false);
    crate::hud::hide_hud(app);
    crate::tray::show_or_recreate_main_window(app);
    let _ = app.emit_to(MAIN_WINDOW_LABEL, "update:bloom-in", String::new());
    if let Some(ov) = app.get_webview_window(UPDATE_OVERLAY_LABEL) {
        let _ = ov.set_always_on_top(true);
    }
}
