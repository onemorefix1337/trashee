use crate::storage::app_data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const MINI_WINDOW_LABEL: &str = "mini";
const MINI_MARGIN: f64 = 32.0;
const MINI_LYRICS_HEIGHT: f64 = 44.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniLook {
    pub opacity: f64,
    pub width: f64,
    pub height: f64,
    pub lyrics: bool,
}

impl Default for MiniLook {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            width: 420.0,
            height: 188.0,
            lyrics: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniConfig {
    pub opacity: f64,
    pub width: f64,
    pub height: f64,
    pub lyrics: bool,
    pub anchor: String,
    #[serde(default)]
    pub visible: bool,
}

impl Default for MiniConfig {
    fn default() -> Self {
        let d = MiniLook::default();
        Self {
            opacity: d.opacity,
            width: d.width,
            height: d.height,
            lyrics: d.lyrics,
            anchor: "br".to_string(),
            visible: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniTrack {
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_uri: Option<String>,
    pub playing: bool,
    pub liked: bool,
    pub line: String,
}

pub struct MiniManager {
    config: Mutex<MiniConfig>,
    last_track: Mutex<Option<MiniTrack>>,
    path: PathBuf,
}

impl MiniManager {
    pub fn new() -> Self {
        let path = app_data_dir().join("mini.json");
        let mut cfg: MiniConfig = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        cfg.visible = false;
        cfg.width = cfg.width.clamp(320.0, 640.0);
        cfg.height = cfg.height.clamp(150.0, 260.0);
        cfg.opacity = cfg.opacity.clamp(0.2, 1.0);
        Self {
            config: Mutex::new(cfg),
            last_track: Mutex::new(None),
            path,
        }
    }

    pub fn config(&self) -> MiniConfig {
        self.config.lock().unwrap().clone()
    }

    fn save(&self, cfg: &MiniConfig) {
        if let Ok(json) = serde_json::to_string(cfg) {
            let _ = fs::write(&self.path, json);
        }
    }

    pub fn set_track(&self, app: &AppHandle, track: Option<MiniTrack>) {
        *self.last_track.lock().unwrap() = track.clone();
        if app.get_webview_window(MINI_WINDOW_LABEL).is_some() {
            let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:state", track);
        }
    }

    pub fn last_track(&self) -> Option<MiniTrack> {
        self.last_track.lock().unwrap().clone()
    }

    pub fn set_look(&self, app: &AppHandle, patch: serde_json::Value) {
        let cfg = {
            let mut c = self.config.lock().unwrap();
            if let Some(op) = patch.get("opacity").and_then(|v| v.as_f64()) {
                c.opacity = op.clamp(0.2, 1.0);
            }
            if let Some(w) = patch.get("width").and_then(|v| v.as_f64()) {
                c.width = w.clamp(320.0, 640.0);
            }
            if let Some(h) = patch.get("height").and_then(|v| v.as_f64()) {
                c.height = h.clamp(150.0, 260.0);
            }
            if let Some(l) = patch.get("lyrics").and_then(|v| v.as_bool()) {
                c.lyrics = l;
            }
            self.save(&c);
            c.clone()
        };
        if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
            apply_bounds(&win, app, &cfg);
            let look = MiniLook {
                opacity: cfg.opacity,
                width: cfg.width,
                height: cfg.height,
                lyrics: cfg.lyrics,
            };
            let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:look", look.clone());
            let _ = app.emit("mini:look", look);
        }
    }

    pub fn set_anchor(&self, app: &AppHandle, anchor: String) {
        let cfg = {
            let mut c = self.config.lock().unwrap();
            c.anchor = anchor;
            self.save(&c);
            c.clone()
        };
        if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
            apply_bounds(&win, app, &cfg);
        }
    }

    pub fn toggle(&self, app: &AppHandle) {
        if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
            let _ = win.close();
            self.config.lock().unwrap().visible = false;
            let _ = app.emit("mini:visible", false);
            return;
        }
        let cfg = {
            let mut c = self.config.lock().unwrap();
            c.visible = true;
            c.clone()
        };
        let (x, y, w, h) = compute_bounds(app, &cfg);
        let builder = WebviewWindowBuilder::new(
            app,
            MINI_WINDOW_LABEL,
            WebviewUrl::App("mini.html".into()),
        )
        .title("trashee mini")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .position(x, y)
        .inner_size(w, h)
        .visible(true)
        .browser_accelerator_keys(false)
        .zoom_hotkeys_enabled(false)
        .disable_drag_drop_handler();

        #[cfg(target_os = "macos")]
        let builder = builder.allow_link_preview(false);

        if let Ok(win) = builder.build() {
            crate::tray::harden_webview(&win);
            let _ = win.show();
            let _ = app.emit("mini:visible", true);
        }
    }

    pub fn on_closed(&self, app: &AppHandle) {
        self.config.lock().unwrap().visible = false;
        let _ = app.emit("mini:visible", false);
    }
}

fn compute_bounds(app: &AppHandle, cfg: &MiniConfig) -> (f64, f64, f64, f64) {
    let total_h = cfg.height + if cfg.lyrics { MINI_LYRICS_HEIGHT } else { 0.0 };
    let (mx, my, mw, mh) = if let Ok(Some(mon)) = app.primary_monitor() {
        let sf = mon.scale_factor().max(1.0);
        (
            mon.position().x as f64 / sf,
            mon.position().y as f64 / sf,
            mon.size().width as f64 / sf,
            mon.size().height as f64 / sf,
        )
    } else {
        (0.0, 0.0, 1440.0, 900.0)
    };
    let x = match cfg.anchor.as_str() {
        "tl" | "bl" => mx + MINI_MARGIN,
        "tc" | "bc" => mx + (mw - cfg.width) / 2.0,
        _ => mx + mw - cfg.width - MINI_MARGIN,
    };
    let y = match cfg.anchor.as_str() {
        "tl" | "tc" | "tr" => my + MINI_MARGIN + 24.0,
        _ => my + mh - total_h - MINI_MARGIN - 40.0,
    };
    (x, y, cfg.width, total_h)
}

fn apply_bounds(win: &WebviewWindow, app: &AppHandle, cfg: &MiniConfig) {
    let (x, y, w, h) = compute_bounds(app, cfg);
    let _ = win.set_position(LogicalPosition::new(x, y));
    let _ = win.set_size(LogicalSize::new(w, h));
}
