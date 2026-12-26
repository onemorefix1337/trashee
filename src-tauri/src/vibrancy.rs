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
        use objc2::rc::Retained;
        use objc2::{MainThreadMarker, MainThreadOnly};
        use objc2_app_kit::{
            NSAnimatablePropertyContainer, NSAnimationContext, NSUserInterfaceItemIdentification,
            NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
            NSVisualEffectView, NSWindow, NSWindowOrderingMode,
        };
        use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };

        let Ok(ns_win_ptr) = win.ns_window() else {
            return;
        };
        if ns_win_ptr.is_null() {
            return;
        }
        // SAFETY: Tauri returns a valid NSWindow pointer for the lifetime of this main-thread closure.
        let ns_win: &NSWindow = unsafe { &*(ns_win_ptr as *const NSWindow) };
        let Some(content_view): Option<Retained<NSView>> = ns_win.contentView() else {
            return;
        };

        let target_id = NSString::from_str(SIDEBAR_VIBRANCY_ID);
        let subviews = content_view.subviews();
        let mut existing: Option<Retained<NSVisualEffectView>> = None;
        for sv in subviews.iter() {
            if let Some(sv_id) = sv.identifier() {
                if sv_id.isEqualToString(&target_id) {
                    existing = sv.downcast::<NSVisualEffectView>().ok();
                    break;
                }
            }
        }

        if !visible || width < 4.0 || height < 4.0 {
            if let Some(effect_view) = existing {
                if !effect_view.isHidden() {
                    NSAnimationContext::beginGrouping();
                    let ctx = NSAnimationContext::currentContext();
                    ctx.setDuration(0.22);
                    effect_view.animator().setAlphaValue(0.0);
                    NSAnimationContext::endGrouping();
                }
            }
            return;
        }

        let bounds = content_view.bounds();
        let cy = if content_view.isFlipped() {
            y
        } else {
            bounds.size.height - y - height
        };
        let frame = NSRect::new(NSPoint::new(x, cy), NSSize::new(width, height));

        let mut newly_shown = false;
        let effect_view = match existing {
            Some(ev) => {
                if ev.isHidden() || ev.alphaValue() < 0.95 {
                    newly_shown = true;
                }
                ev
            }
            None => {
                let ev = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), frame);
                ev.setIdentifier(Some(&target_id));
                ev.setMaterial(NSVisualEffectMaterial::HUDWindow);
                ev.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
                ev.setState(NSVisualEffectState::Active);
                ev.setWantsLayer(true);
                ev.setAutoresizingMask(objc2_app_kit::NSAutoresizingMaskOptions::empty());
                ev.setAlphaValue(0.0);
                content_view.addSubview_positioned_relativeTo(
                    &ev,
                    NSWindowOrderingMode::Below,
                    None,
                );
                newly_shown = true;
                ev
            }
        };

        effect_view.setFrame(frame);
        effect_view.setHidden(false);
        if let Some(layer) = effect_view.layer() {
            layer.setCornerRadius(radius);
            layer.setMasksToBounds(true);
        }

        if newly_shown {
            NSAnimationContext::beginGrouping();
            let ctx = NSAnimationContext::currentContext();
            ctx.setDuration(0.26);
            effect_view.animator().setAlphaValue(1.0);
            NSAnimationContext::endGrouping();
        } else {
            effect_view.setAlphaValue(1.0);
        }
    });
}

#[cfg(target_os = "windows")]
mod win_acrylic {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows_sys::Win32::Foundation::{HWND, POINT};
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, CreateRoundRectRgn, SetWindowRgn};
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, IsWindow, RegisterClassW, SetWindowPos, ShowWindow,
        SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TRANSPARENT, WS_POPUP,
    };

    const CLASS_NAME: &[u16] = &[
        b'T' as u16, b'r' as u16, b'a' as u16, b's' as u16, b'h' as u16, b'e' as u16,
        b'e' as u16, b'V' as u16, b'i' as u16, b'b' as u16, b'r' as u16, b'a' as u16,
        b'n' as u16, b'c' as u16, b'y' as u16, 0,
    ];

    static BACKDROP_HWND: AtomicIsize = AtomicIsize::new(0);
    static CLASS_REGISTERED: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attribute: u32,
        data: *mut c_void,
        size_of_data: usize,
    }

    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;

    unsafe fn apply_acrylic(hwnd: HWND) {
        let user32_name: [u16; 11] = [
            b'u' as u16, b's' as u16, b'e' as u16, b'r' as u16, b'3' as u16, b'2' as u16,
            b'.' as u16, b'd' as u16, b'l' as u16, b'l' as u16, 0,
        ];
        let h_user32 = GetModuleHandleW(user32_name.as_ptr());
        if h_user32.is_null() {
            return;
        }
        let proc = GetProcAddress(h_user32, b"SetWindowCompositionAttribute\0".as_ptr());
        let Some(proc_addr) = proc else {
            return;
        };
        let set_attr: SetWindowCompositionAttributeFn = std::mem::transmute(proc_addr);

        // 4 = ACCENT_ENABLE_ACRYLICBLURBEHIND (Win10 1803+ & Win11)
        // Dark translucent tint ABGR (0xAA alpha, #121218)
        let mut policy = AccentPolicy {
            accent_state: 4,
            accent_flags: 2,
            gradient_color: 0xAA_18_12_12,
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attribute: 19, // WCA_ACCENT_POLICY
            data: (&mut policy as *mut AccentPolicy).cast(),
            size_of_data: std::mem::size_of::<AccentPolicy>(),
        };
        let ok = set_attr(hwnd, &mut data);
        if ok == 0 {
            // Fallback: 3 = ACCENT_ENABLE_BLURBEHIND
            policy.accent_state = 3;
            let _ = set_attr(hwnd, &mut data);
        }
    }

    unsafe fn ensure_backdrop(owner: HWND) -> HWND {
        let existing = BACKDROP_HWND.load(Ordering::Relaxed) as HWND;
        if !existing.is_null() && IsWindow(existing) != 0 {
            return existing;
        }
        let hinst = GetModuleHandleW(std::ptr::null());
        if !CLASS_REGISTERED.swap(true, Ordering::SeqCst) {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(DefWindowProcW),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinst,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: CLASS_NAME.as_ptr(),
            };
            let _ = RegisterClassW(&wc);
        }
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
            CLASS_NAME.as_ptr(),
            CLASS_NAME.as_ptr(),
            WS_POPUP,
            0,
            0,
            1,
            1,
            owner,
            std::ptr::null_mut(),
            hinst,
            std::ptr::null(),
        );
        if !hwnd.is_null() {
            apply_acrylic(hwnd);
            BACKDROP_HWND.store(hwnd as isize, Ordering::Relaxed);
        }
        hwnd
    }

    pub fn update(
        main_hwnd: HWND,
        scale: f64,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        radius: f64,
        visible: bool,
    ) {
        unsafe {
            if !visible || width < 4.0 || height < 4.0 {
                let existing = BACKDROP_HWND.load(Ordering::Relaxed) as HWND;
                if !existing.is_null() && IsWindow(existing) != 0 {
                    ShowWindow(existing, SW_HIDE);
                }
                return;
            }
            let backdrop = ensure_backdrop(main_hwnd);
            if backdrop.is_null() {
                return;
            }
            let mut pt = POINT {
                x: (x * scale).round() as i32,
                y: (y * scale).round() as i32,
            };
            ClientToScreen(main_hwnd, &mut pt);
            let pw = (width * scale).round() as i32;
            let ph = (height * scale).round() as i32;
            let pr = (radius * scale * 2.0).round() as i32;

            let rgn = CreateRoundRectRgn(0, 0, pw + 1, ph + 1, pr, pr);
            if !rgn.is_null() {
                let _ = SetWindowRgn(backdrop, rgn, 1);
            }
            // Place directly beneath main_hwnd so WebView2 renders crisp UI over Acrylic.
            // In Win32 Z-order, hwndInsertAfter precedes hwnd (so backdrop sits behind main_hwnd).
            SetWindowPos(
                backdrop,
                main_hwnd,
                pt.x,
                pt.y,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

#[cfg(target_os = "windows")]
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
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let scale = win.scale_factor().unwrap_or(1.0);
        win_acrylic::update(hwnd.0 as _, scale, x, y, width, height, radius, visible);
    });
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
