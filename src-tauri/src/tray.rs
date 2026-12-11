use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

pub const MAIN_WINDOW_LABEL: &str = "main";

pub fn show_or_recreate_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("trashee")
    .inner_size(1160.0, 760.0)
    .min_inner_size(820.0, 580.0)
    .resizable(true)
    .visible(true);

    #[cfg(target_os = "macos")]
    {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }

    if let Ok(win) = builder.build() {
        let _ = win.set_focus();
    }
}

pub fn setup_tray<F>(app: &AppHandle, on_action: F) -> tauri::Result<()>
where
    F: Fn(&AppHandle, &str) + Send + Sync + 'static,
{
    let open_item = MenuItem::with_id(app, "open", "Открыть trashee", true, None::<&str>)?;
    let hud_item = MenuItem::with_id(app, "hud", "Spatial HUD (Alt+Space)", true, None::<&str>)?;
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
