use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const MAIN_WINDOW_LABEL: &str = "main";
static INITIAL_SPLASH_SHOWN: AtomicBool = AtomicBool::new(false);

pub fn harden_webview(win: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    let _ = win.with_webview(|wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
                let _ = settings.SetIsStatusBarEnabled(false);
                let _ = settings.SetIsZoomControlEnabled(false);
                let _ = settings.SetAreDevToolsEnabled(false);
            }
        }
    });
    #[cfg(not(target_os = "windows"))]
    let _ = win;
}

pub fn show_or_recreate_main_window(app: &AppHandle) {
    let just_updated = crate::update_overlay::has_just_updated_marker();
    let skip_splash = INITIAL_SPLASH_SHOWN.swap(true, Ordering::SeqCst) || just_updated;

    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        crate::hud::set_opened_from_main(false);
        #[cfg(target_os = "macos")]
        let _ = app.show();
        harden_webview(&win);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = tauri::Emitter::emit_to(app, MAIN_WINDOW_LABEL, "window:ensure-visible", ());
        return;
    }

    let init_script = if skip_splash {
        "window.__TRASHEE_SKIP_SPLASH__ = true;"
    } else {
        "window.__TRASHEE_SKIP_SPLASH__ = false;"
    };

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .initialization_script(init_script)
    .title("trashee")
    .inner_size(1160.0, 760.0)
    .min_inner_size(820.0, 580.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(true)
    .visible(!just_updated)
    .browser_accelerator_keys(false)
    .zoom_hotkeys_enabled(false)
    .disable_drag_drop_handler();

    #[cfg(target_os = "macos")]
    let builder = builder.allow_link_preview(false);

    if let Ok(win) = builder.build() {
        #[cfg(target_os = "windows")]
        {
            let w = win.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(250));
                harden_webview(&w);
            });
        }
        #[cfg(not(target_os = "windows"))]
        harden_webview(&win);
        if !just_updated {
            let _ = win.set_focus();
        }
    }
}

pub fn setup_tray<F>(app: &AppHandle, on_action: F) -> tauri::Result<()>
where
    F: Fn(&AppHandle, &str) + Send + Sync + 'static,
{
    let open_item = MenuItem::with_id(app, "open", "Открыть trashee", true, None::<&str>)?;
    let hud_item = MenuItem::with_id(app, "hud", "Spatial HUD", true, None::<&str>)?;
    let toggle_item = MenuItem::with_id(app, "toggle", "Пауза / Продолжить", true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "next", "Следующий трек", true, None::<&str>)?;
    let prev_item = MenuItem::with_id(app, "prev", "Предыдущий трек", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &hud_item,
            &sep,
            &toggle_item,
            &next_item,
            &prev_item,
            &sep,
            &quit_item,
        ],
    )?;

    let icon = app.default_window_icon().cloned();
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("trashee")
        .show_menu_on_left_click(false);

    if let Some(ic) = icon {
        builder = builder.icon(ic);
    }

    let handler = std::sync::Arc::new(on_action);
    let h_menu = std::sync::Arc::clone(&handler);
    let _tray = builder
        .on_menu_event(move |app, event| {
            h_menu(app, event.id.as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_or_recreate_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}
