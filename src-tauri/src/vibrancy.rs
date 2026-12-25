use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
const SIDEBAR_VIBRANCY_ID: &str = "trashee.sidebar.vibrancy";

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_sidebar_vibrancy(
    window: WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    visible: bool,
) {
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        use cocoa::base::{id, nil};
        use cocoa::foundation::{NSPoint, NSRect, NSSize, NSString};
        use objc::runtime::{Object, BOOL, NO, YES};
        use objc::{class, msg_send, sel, sel_impl};

        unsafe {
            let Ok(ns_win_ptr) = win.ns_window() else {
                return;
            };
            let ns_win = ns_win_ptr as *mut Object;
            if ns_win.is_null() {
                return;
            }
            let content_view: *mut Object = msg_send![ns_win, contentView];
            if content_view.is_null() {
                return;
            }

            let target_id: id = NSString::alloc(nil).init_str(SIDEBAR_VIBRANCY_ID);
            let subviews: *mut Object = msg_send![content_view, subviews];
            let count: usize = msg_send![subviews, count];
            let mut effect_view: *mut Object = std::ptr::null_mut();
            for i in 0..count {
                let sv: *mut Object = msg_send![subviews, objectAtIndex: i];
                if sv.is_null() {
                    continue;
                }
                let sv_id: *mut Object = msg_send![sv, identifier];
                if !sv_id.is_null() {
                    let eq: BOOL = msg_send![sv_id, isEqualToString: target_id];
                    if eq == YES {
                        effect_view = sv;
                        break;
                    }
                }
            }

            if !visible || width < 4.0 || height < 4.0 {
                if !effect_view.is_null() {
                    let was_hidden: BOOL = msg_send![effect_view, isHidden];
                    if was_hidden == NO {
                        let ctx_cls = class!(NSAnimationContext);
                        let _: () = msg_send![ctx_cls, beginGrouping];
                        let cur_ctx: *mut Object = msg_send![ctx_cls, currentContext];
                        let _: () = msg_send![cur_ctx, setDuration: 0.22f64];
                        let animator: *mut Object = msg_send![effect_view, animator];
                        let _: () = msg_send![animator, setAlphaValue: 0.0f64];
                        let _: () = msg_send![ctx_cls, endGrouping];
                    }
                }
                let _: () = msg_send![target_id, release];
                return;
            }

            let bounds: NSRect = msg_send![content_view, bounds];
            let is_flipped: BOOL = msg_send![content_view, isFlipped];
            let cy = if is_flipped == YES {
                y
            } else {
                bounds.size.height - y - height
            };
            let frame = NSRect::new(NSPoint::new(x, cy), NSSize::new(width, height));

            let mut newly_shown = false;
            if effect_view.is_null() {
                let cls = class!(NSVisualEffectView);
                let alloc: *mut Object = msg_send![cls, alloc];
                effect_view = msg_send![alloc, initWithFrame: frame];
                if effect_view.is_null() {
                    let _: () = msg_send![target_id, release];
                    return;
                }
                // NSUserInterfaceItemIdentification.identifier (supported on every NSView!)
                let _: () = msg_send![effect_view, setIdentifier: target_id];
                // 13 = NSVisualEffectMaterialHUDWindow (dark translucent frosted glass)
                let _: () = msg_send![effect_view, setMaterial: 13isize];
                // 0 = NSVisualEffectBlendingModeBehindWindow (blurs actual desktop wallpaper)
                let _: () = msg_send![effect_view, setBlendingMode: 0isize];
                // 1 = NSVisualEffectStateActive (stays frosted even when window is unfocused)
                let _: () = msg_send![effect_view, setState: 1isize];
                let _: () = msg_send![effect_view, setWantsLayer: YES];
                let _: () = msg_send![effect_view, setAutoresizingMask: 0usize];
                let _: () = msg_send![effect_view, setAlphaValue: 0.0f64];
                // -1 = NSWindowBelow relative to nil -> always behind the WKWebView
                let _: () = msg_send![
                    content_view,
                    addSubview: effect_view
                    positioned: -1isize
                    relativeTo: nil
                ];
                let _: () = msg_send![effect_view, release];
                newly_shown = true;
            } else {
                let was_hidden: BOOL = msg_send![effect_view, isHidden];
                let cur_alpha: f64 = msg_send![effect_view, alphaValue];
                if was_hidden == YES || cur_alpha < 0.95 {
                    newly_shown = true;
                }
            }

            let _: () = msg_send![target_id, release];
            let _: () = msg_send![effect_view, setFrame: frame];
            let _: () = msg_send![effect_view, setHidden: NO];
            let layer: *mut Object = msg_send![effect_view, layer];
            if !layer.is_null() {
                let _: () = msg_send![layer, setCornerRadius: radius];
                let _: () = msg_send![layer, setMasksToBounds: YES];
            }
            if newly_shown {
                let ctx_cls = class!(NSAnimationContext);
                let _: () = msg_send![ctx_cls, beginGrouping];
                let cur_ctx: *mut Object = msg_send![ctx_cls, currentContext];
                let _: () = msg_send![cur_ctx, setDuration: 0.26f64];
                let animator: *mut Object = msg_send![effect_view, animator];
                let _: () = msg_send![animator, setAlphaValue: 1.0f64];
                let _: () = msg_send![ctx_cls, endGrouping];
            } else {
                let _: () = msg_send![effect_view, setAlphaValue: 1.0f64];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn set_sidebar_vibrancy(
    _window: WebviewWindow,
    _x: f64,
    _y: f64,
    _width: f64,
    _height: f64,
    _radius: f64,
    _visible: bool,
) {
}
