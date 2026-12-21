use crate::storage::app_data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const MINI_WINDOW_LABEL: &str = "mini";
const MINI_MARGIN: f64 = 32.0;
const MINI_LYRICS_HEIGHT: f64 = 44.0;
const NOTCH_EXPANDED_W: f64 = 428.0;
const NOTCH_EXPANDED_CONTENT_H: f64 = 142.0;
const NOTCH_WIN_PAD_X: f64 = 56.0;
const NOTCH_WIN_PAD_Y: f64 = 56.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotchGeometry {
    pub has_notch: bool,
    pub width: f64,
    pub height: f64,
}

impl Default for NotchGeometry {
    fn default() -> Self {
        Self {
            has_notch: false,
            width: 196.0,
            height: 28.0,
        }
    }
}

fn default_shape() -> String {
    "card".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniLook {
    pub opacity: f64,
    pub width: f64,
    pub height: f64,
    pub lyrics: bool,
    #[serde(default = "default_shape")]
    pub shape: String,
}

impl Default for MiniLook {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            width: 420.0,
            height: 188.0,
            lyrics: false,
            shape: default_shape(),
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
    #[serde(default = "default_shape")]
    pub shape: String,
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
            shape: d.shape,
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
    watch_gen: Arc<AtomicU64>,
    notch_hovered: Arc<AtomicBool>,
    last_notch_geom: Arc<Mutex<NotchGeometry>>,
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
            watch_gen: Arc::new(AtomicU64::new(0)),
            notch_hovered: Arc::new(AtomicBool::new(false)),
            last_notch_geom: Arc::new(Mutex::new(NotchGeometry::default())),
        }
    }

    pub fn config(&self) -> MiniConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn notch_geom(&self) -> NotchGeometry {
        *self.last_notch_geom.lock().unwrap()
    }

    fn save(&self, cfg: &MiniConfig) {
        if let Ok(json) = serde_json::to_string(cfg) {
            let _ = fs::write(&self.path, json);
        }
    }

    fn stop_watcher(&self) {
        self.watch_gen.fetch_add(1, Ordering::SeqCst);
        self.notch_hovered.store(false, Ordering::SeqCst);
    }

    fn start_watcher(&self, app: &AppHandle) {
        #[cfg(target_os = "macos")]
        {
            let gen = self.watch_gen.fetch_add(1, Ordering::SeqCst) + 1;
            self.notch_hovered.store(false, Ordering::SeqCst);
            let watch_gen = Arc::clone(&self.watch_gen);
            let hovered_flag = Arc::clone(&self.notch_hovered);
            let cached_geom = Arc::clone(&self.last_notch_geom);
            let handle = app.clone();
            std::thread::spawn(move || {
                use std::time::{Duration, Instant};
                let in_flight = Arc::new(AtomicBool::new(false));
                let state = Arc::new(Mutex::new((
                    false,
                    None::<Instant>,
                    None::<NotchGeometry>,
                    0u64,
                )));
                while watch_gen.load(Ordering::SeqCst) == gen {
                    if !in_flight.swap(true, Ordering::SeqCst) {
                        let h = handle.clone();
                        let wg = Arc::clone(&watch_gen);
                        let hf = Arc::clone(&hovered_flag);
                        let cg = Arc::clone(&cached_geom);
                        let inf = Arc::clone(&in_flight);
                        let st = Arc::clone(&state);
                        let _ = handle.run_on_main_thread(move || {
                            if wg.load(Ordering::SeqCst) != gen {
                                inf.store(false, Ordering::SeqCst);
                                return;
                            }
                            let Some(win) = h.get_webview_window(MINI_WINDOW_LABEL) else {
                                inf.store(false, Ordering::SeqCst);
                                return;
                            };
                            let sg = macos::screen_notch_geom();
                            let mouse = macos::mouse_location();
                            let mut guard = st.lock().unwrap();
                            if guard.2 != Some(sg.geom) {
                                guard.2 = Some(sg.geom);
                                *cg.lock().unwrap() = sg.geom;
                                macos::apply_notch_frame(&win, &sg);
                                let _ = h.emit_to(MINI_WINDOW_LABEL, "mini:notch-geom", sg.geom);
                            }

                            let trigger_half_w = if sg.geom.has_notch {
                                sg.geom.width / 2.0 + 16.0
                            } else {
                                88.0
                            };
                            let trigger_h = if sg.geom.has_notch {
                                sg.geom.height + 4.0
                            } else {
                                18.0
                            };
                            let in_trigger = (mouse.0 - sg.center_x).abs() <= trigger_half_w
                                && mouse.1 >= sg.top_y - trigger_h
                                && mouse.1 <= sg.top_y + 2.0;

                            let expanded_h = if sg.geom.has_notch {
                                sg.geom.height + NOTCH_EXPANDED_CONTENT_H
                            } else {
                                152.0
                            };
                            let in_expanded =
                                (mouse.0 - sg.center_x).abs() <= NOTCH_EXPANDED_W / 2.0 + 14.0
                                    && mouse.1 >= sg.top_y - expanded_h - 14.0
                                    && mouse.1 <= sg.top_y + 2.0;

                            let currently_hovered = guard.0;
                            if !currently_hovered && in_trigger {
                                guard.0 = true;
                                guard.1 = None;
                                guard.3 = guard.3.wrapping_add(1);
                                hf.store(true, Ordering::SeqCst);
                                let _ = win.set_ignore_cursor_events(false);
                                let _ = h.emit_to(MINI_WINDOW_LABEL, "mini:notch-hover", true);
                            } else if currently_hovered {
                                if in_expanded {
                                    guard.1 = None;
                                } else {
                                    let since = *guard.1.get_or_insert_with(Instant::now);
                                    if since.elapsed() >= Duration::from_millis(160) {
                                        guard.0 = false;
                                        guard.1 = None;
                                        guard.3 = guard.3.wrapping_add(1);
                                        let hgen = guard.3;
                                        hf.store(false, Ordering::SeqCst);
                                        let _ = h.emit_to(
                                            MINI_WINDOW_LABEL,
                                            "mini:notch-hover",
                                            false,
                                        );
                                        let h2 = h.clone();
                                        let h3 = h.clone();
                                        let wg2 = Arc::clone(&wg);
                                        let st2 = Arc::clone(&st);
                                        std::thread::spawn(move || {
                                            std::thread::sleep(Duration::from_millis(320));
                                            if wg2.load(Ordering::SeqCst) != gen {
                                                return;
                                            }
                                            let _ = h2.run_on_main_thread(move || {
                                                if wg2.load(Ordering::SeqCst) != gen {
                                                    return;
                                                }
                                                let g = st2.lock().unwrap();
                                                if !g.0 && g.3 == hgen {
                                                    if let Some(w) =
                                                        h3.get_webview_window(MINI_WINDOW_LABEL)
                                                    {
                                                        let _ = w.set_ignore_cursor_events(true);
                                                    }
                                                }
                                            });
                                        });
                                    }
                                }
                            }
                            drop(guard);
                            inf.store(false, Ordering::SeqCst);
                        });
                    }
                    std::thread::sleep(Duration::from_millis(32));
                }
            });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = app;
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
        let (prev_shape, cfg) = {
            let mut c = self.config.lock().unwrap();
            let prev = c.shape.clone();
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
            if let Some(s) = patch.get("shape").and_then(|v| v.as_str()) {
                if s == "notch" || s == "card" {
                    c.shape = s.to_string();
                }
            }
            self.save(&c);
            (prev, c.clone())
        };
        if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
            if cfg.shape == "notch" {
                #[cfg(target_os = "macos")]
                {
                    let sg = macos::screen_notch_geom();
                    *self.last_notch_geom.lock().unwrap() = sg.geom;
                    macos::configure_notch_window(&win);
                    macos::apply_notch_frame(&win, &sg);
                    let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:notch-geom", sg.geom);
                    if prev_shape != "notch" {
                        let _ = win.set_ignore_cursor_events(true);
                        let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:notch-hover", false);
                        self.start_watcher(app);
                    }
                }
                #[cfg(not(target_os = "macos"))]
                {
                    apply_bounds(&win, app, &cfg);
                }
            } else {
                if prev_shape == "notch" {
                    self.stop_watcher();
                    #[cfg(target_os = "macos")]
                    macos::configure_card_window(&win);
                    let _ = win.set_ignore_cursor_events(false);
                    let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:notch-hover", false);
                }
                apply_bounds(&win, app, &cfg);
            }
            let look = MiniLook {
                opacity: cfg.opacity,
                width: cfg.width,
                height: cfg.height,
                lyrics: cfg.lyrics,
                shape: cfg.shape.clone(),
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
        if cfg.shape != "notch" {
            if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
                apply_bounds(&win, app, &cfg);
            }
        }
    }

    pub fn toggle(&self, app: &AppHandle) {
        if let Some(win) = app.get_webview_window(MINI_WINDOW_LABEL) {
            self.stop_watcher();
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
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .position(x, y)
        .inner_size(w, h)
        .visible(cfg.shape != "notch")
        .browser_accelerator_keys(false)
        .zoom_hotkeys_enabled(false)
        .disable_drag_drop_handler();

        #[cfg(target_os = "macos")]
        let builder = builder
            .allow_link_preview(false)
            .visible_on_all_workspaces(true);

        if let Ok(win) = builder.build() {
            crate::tray::harden_webview(&win);
            if cfg.shape == "notch" {
                #[cfg(target_os = "macos")]
                {
                    let sg = macos::screen_notch_geom();
                    *self.last_notch_geom.lock().unwrap() = sg.geom;
                    macos::configure_notch_window(&win);
                    macos::apply_notch_frame(&win, &sg);
                    let _ = win.set_ignore_cursor_events(true);
                    let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:notch-geom", sg.geom);
                    let _ = app.emit_to(MINI_WINDOW_LABEL, "mini:notch-hover", false);
                    self.start_watcher(app);
                }
            }
            let _ = win.show();
            let _ = app.emit("mini:visible", true);
        }
    }

    pub fn on_closed(&self, app: &AppHandle) {
        self.stop_watcher();
        self.config.lock().unwrap().visible = false;
        let _ = app.emit("mini:visible", false);
    }
}

fn compute_bounds(app: &AppHandle, cfg: &MiniConfig) -> (f64, f64, f64, f64) {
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
    if cfg.shape == "notch" {
        let nw = NOTCH_EXPANDED_W + NOTCH_WIN_PAD_X * 2.0;
        let nh = 34.0 + NOTCH_EXPANDED_CONTENT_H + NOTCH_WIN_PAD_Y;
        let nx = mx + (mw - nw) / 2.0;
        let ny = my;
        return (nx, ny, nw, nh);
    }
    let total_h = cfg.height + if cfg.lyrics { MINI_LYRICS_HEIGHT } else { 0.0 };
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

#[cfg(target_os = "macos")]
mod macos {
    use super::{NotchGeometry, NOTCH_EXPANDED_CONTENT_H, NOTCH_EXPANDED_W, NOTCH_WIN_PAD_X, NOTCH_WIN_PAD_Y};
    use std::ffi::{c_char, c_void, CStr};
    use tauri::WebviewWindow;

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct NSPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct NSSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct NSRect {
        origin: NSPoint,
        size: NSSize,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Debug, Default)]
    struct NSEdgeInsets {
        top: f64,
        left: f64,
        bottom: f64,
        right: f64,
    }

    #[derive(Clone, Copy, Debug)]
    pub struct ScreenNotchGeom {
        pub geom: NotchGeometry,
        pub center_x: f64,
        pub top_y: f64,
    }

    const NS_MAIN_MENU_PLUS_3: isize = 27;
    const NS_FLOATING_WINDOW_LEVEL: isize = 3;
    // CanJoinAllSpaces (1) | Stationary (16) | IgnoresCycle (64) | FullScreenAuxiliary (256)
    const NOTCH_COLLECTION_BEHAVIOR: usize = 1 | 16 | 64 | 256;

    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
        #[cfg(target_arch = "x86_64")]
        fn objc_msgSend_stret();
    }

    #[inline]
    unsafe fn cls(name: &CStr) -> *mut c_void {
        objc_getClass(name.as_ptr())
    }

    #[inline]
    unsafe fn sel(name: &CStr) -> *mut c_void {
        sel_registerName(name.as_ptr())
    }

    #[inline]
    unsafe fn msg_obj(obj: *mut c_void, s: *mut c_void) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s)
    }

    #[inline]
    unsafe fn msg_obj_usize(obj: *mut c_void, s: *mut c_void, arg: usize) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s, arg)
    }

    #[inline]
    unsafe fn msg_usize(obj: *mut c_void, s: *mut c_void) -> usize {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> usize =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s)
    }

    #[inline]
    unsafe fn msg_responds(obj: *mut c_void, target_sel: *mut c_void) -> bool {
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> bool =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel(c"respondsToSelector:"), target_sel)
    }

    #[inline]
    unsafe fn msg_point(obj: *mut c_void, s: *mut c_void) -> NSPoint {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> NSPoint =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s)
    }

    #[inline]
    unsafe fn msg_rect(obj: *mut c_void, s: *mut c_void) -> NSRect {
        #[cfg(target_arch = "aarch64")]
        {
            let f: extern "C" fn(*mut c_void, *mut c_void) -> NSRect =
                std::mem::transmute(objc_msgSend as *const c_void);
            f(obj, s)
        }
        #[cfg(target_arch = "x86_64")]
        {
            let mut out = NSRect::default();
            let f: extern "C" fn(*mut NSRect, *mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend_stret as *const c_void);
            f(&mut out, obj, s);
            out
        }
    }

    #[inline]
    unsafe fn msg_insets(obj: *mut c_void, s: *mut c_void) -> NSEdgeInsets {
        #[cfg(target_arch = "aarch64")]
        {
            let f: extern "C" fn(*mut c_void, *mut c_void) -> NSEdgeInsets =
                std::mem::transmute(objc_msgSend as *const c_void);
            f(obj, s)
        }
        #[cfg(target_arch = "x86_64")]
        {
            let mut out = NSEdgeInsets::default();
            let f: extern "C" fn(*mut NSEdgeInsets, *mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend_stret as *const c_void);
            f(&mut out, obj, s);
            out
        }
    }

    #[inline]
    unsafe fn msg_set_level(obj: *mut c_void, level: isize) {
        let f: extern "C" fn(*mut c_void, *mut c_void, isize) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel(c"setLevel:"), level);
    }

    #[inline]
    unsafe fn msg_set_behavior(obj: *mut c_void, behavior: usize) {
        let f: extern "C" fn(*mut c_void, *mut c_void, usize) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel(c"setCollectionBehavior:"), behavior);
    }

    #[inline]
    unsafe fn msg_set_bool(obj: *mut c_void, s: *mut c_void, val: bool) {
        let f: extern "C" fn(*mut c_void, *mut c_void, bool) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s, val);
    }

    #[inline]
    unsafe fn msg_set_frame(obj: *mut c_void, rect: NSRect) {
        let f: extern "C" fn(*mut c_void, *mut c_void, NSRect, bool, bool) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, sel(c"setFrame:display:animate:"), rect, true, false);
    }

    pub fn mouse_location() -> (f64, f64) {
        unsafe {
            let ev_cls = cls(c"NSEvent");
            if ev_cls.is_null() {
                return (0.0, 0.0);
            }
            let pt = msg_point(ev_cls, sel(c"mouseLocation"));
            (pt.x, pt.y)
        }
    }

    pub fn screen_notch_geom() -> ScreenNotchGeom {
        unsafe {
            let ns_screen = cls(c"NSScreen");
            if ns_screen.is_null() {
                return ScreenNotchGeom {
                    geom: NotchGeometry::default(),
                    center_x: 720.0,
                    top_y: 900.0,
                };
            }
            let screens = msg_obj(ns_screen, sel(c"screens"));
            let count = if screens.is_null() {
                0
            } else {
                msg_usize(screens, sel(c"count"))
            };

            let sel_safe = sel(c"safeAreaInsets");
            let sel_aux_l = sel(c"auxiliaryTopLeftArea");
            let sel_aux_r = sel(c"auxiliaryTopRightArea");
            let sel_frame = sel(c"frame");

            let mut target: *mut c_void = std::ptr::null_mut();
            for i in 0..count {
                let scr = msg_obj_usize(screens, sel(c"objectAtIndex:"), i);
                if scr.is_null() {
                    continue;
                }
                if msg_responds(scr, sel_safe) {
                    let insets = msg_insets(scr, sel_safe);
                    if insets.top > 0.0 {
                        target = scr;
                        break;
                    }
                }
            }
            if target.is_null() {
                target = msg_obj(ns_screen, sel(c"mainScreen"));
            }
            if target.is_null() && count > 0 {
                target = msg_obj_usize(screens, sel(c"objectAtIndex:"), 0);
            }
            if target.is_null() {
                return ScreenNotchGeom {
                    geom: NotchGeometry::default(),
                    center_x: 720.0,
                    top_y: 900.0,
                };
            }

            let frame = msg_rect(target, sel_frame);
            let top_y = frame.origin.y + frame.size.height;
            let insets = if msg_responds(target, sel_safe) {
                msg_insets(target, sel_safe)
            } else {
                NSEdgeInsets::default()
            };
            let aux_l = if msg_responds(target, sel_aux_l) {
                msg_rect(target, sel_aux_l)
            } else {
                NSRect::default()
            };
            let aux_r = if msg_responds(target, sel_aux_r) {
                msg_rect(target, sel_aux_r)
            } else {
                NSRect::default()
            };

            if insets.top > 0.0 && aux_l.size.width > 0.0 && aux_r.size.width > 0.0 {
                let notch_w = (frame.size.width - aux_l.size.width - aux_r.size.width)
                    .round()
                    .max(120.0);
                let notch_h = insets.top.round().max(24.0);
                let center_x = frame.origin.x + aux_l.size.width + notch_w / 2.0;
                ScreenNotchGeom {
                    geom: NotchGeometry {
                        has_notch: true,
                        width: notch_w,
                        height: notch_h,
                    },
                    center_x,
                    top_y,
                }
            } else {
                ScreenNotchGeom {
                    geom: NotchGeometry {
                        has_notch: false,
                        width: 196.0,
                        height: 28.0,
                    },
                    center_x: frame.origin.x + frame.size.width / 2.0,
                    top_y,
                }
            }
        }
    }

    pub fn configure_notch_window(win: &WebviewWindow) {
        if let Ok(ptr) = win.ns_window() {
            let ns_win = ptr as *mut c_void;
            if ns_win.is_null() {
                return;
            }
            unsafe {
                msg_set_level(ns_win, NS_MAIN_MENU_PLUS_3);
                msg_set_behavior(ns_win, NOTCH_COLLECTION_BEHAVIOR);
                msg_set_bool(ns_win, sel(c"setHasShadow:"), false);
                msg_set_bool(ns_win, sel(c"setOpaque:"), false);
            }
        }
    }

    pub fn configure_card_window(win: &WebviewWindow) {
        if let Ok(ptr) = win.ns_window() {
            let ns_win = ptr as *mut c_void;
            if ns_win.is_null() {
                return;
            }
            unsafe {
                msg_set_level(ns_win, NS_FLOATING_WINDOW_LEVEL);
            }
        }
    }

    pub fn apply_notch_frame(win: &WebviewWindow, sg: &ScreenNotchGeom) {
        if let Ok(ptr) = win.ns_window() {
            let ns_win = ptr as *mut c_void;
            if ns_win.is_null() {
                return;
            }
            let win_w = NOTCH_EXPANDED_W + NOTCH_WIN_PAD_X * 2.0;
            let content_top = if sg.geom.has_notch {
                sg.geom.height
            } else {
                10.0
            };
            let win_h = content_top + NOTCH_EXPANDED_CONTENT_H + NOTCH_WIN_PAD_Y;
            let rect = NSRect {
                origin: NSPoint {
                    x: (sg.center_x - win_w / 2.0).round(),
                    y: (sg.top_y - win_h).round(),
                },
                size: NSSize {
                    width: win_w,
                    height: win_h,
                },
            };
            unsafe {
                msg_set_frame(ns_win, rect);
            }
        }
    }
}
