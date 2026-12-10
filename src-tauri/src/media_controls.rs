use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct OsMediaControls {
    inner: Arc<Mutex<Option<MediaControls>>>,
}

#[cfg(windows)]
fn create_hidden_hwnd() -> Option<*mut std::ffi::c_void> {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, RegisterClassW, HWND_MESSAGE, WNDCLASSW,
    };
    unsafe {
        let hinstance = GetModuleHandleW(std::ptr::null());
        let class_name: Vec<u16> = "TrasheeMediaHwnd\0".encode_utf16().collect();
        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(DefWindowProcW),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            class_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            std::ptr::null_mut(),
            hinstance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            None
        } else {
            Some(hwnd)
        }
    }
}

impl OsMediaControls {
    pub fn new<F>(on_event: F) -> Self
    where
        F: Fn(MediaControlEvent) + Send + Sync + 'static,
    {
        #[cfg(windows)]
        let hwnd = create_hidden_hwnd();
        #[cfg(not(windows))]
        let hwnd: Option<*mut std::ffi::c_void> = None;

        let config = PlatformConfig {
            dbus_name: "app_trashee",
            display_name: "trashee",
            hwnd,
        };

        let mut controls = MediaControls::new(config).ok();
        if let Some(ref mut ctrl) = controls {
            let cb = Arc::new(on_event);
            let _ = ctrl.attach(move |event| cb(event));
        }

        Self {
            inner: Arc::new(Mutex::new(controls)),
        }
    }

    pub fn set_metadata(&self, title: &str, artist: &str, album: Option<&str>, cover_url: Option<&str>, duration_sec: f64) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(ref mut ctrl) = *g {
                let dur = if duration_sec > 0.0 {
                    Some(Duration::from_secs_f64(duration_sec))
                } else {
                    None
                };
                let _ = ctrl.set_metadata(MediaMetadata {
                    title: Some(title),
                    artist: Some(artist),
                    album,
                    cover_url,
                    duration: dur,
                });
            }
        }
    }

    pub fn set_playback(&self, playing: bool, position_sec: f64) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(ref mut ctrl) = *g {
                let pos = Some(MediaPosition(Duration::from_secs_f64(position_sec.max(0.0))));
                let playback = if playing {
                    MediaPlayback::Playing { progress: pos }
                } else {
                    MediaPlayback::Paused { progress: pos }
                };
                let _ = ctrl.set_playback(playback);
            }
        }
    }
}
