use crate::types::PresenceInfo;
use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::{Arc, Mutex};

const CLIENT_ID: &str = "1494997149994160259";

pub struct DiscordManager {
    enabled: Arc<Mutex<bool>>,
    client: Arc<Mutex<Option<DiscordIpcClient>>>,
}

impl DiscordManager {
    pub fn new() -> Self {
        Self {
            enabled: Arc::new(Mutex::new(false)),
            client: Arc::new(Mutex::new(None)),
        }
    }

    pub fn is_available(&self) -> bool {
        #[cfg(windows)]
        {
            std::path::Path::new(r"\\?\pipe\discord-ipc-0").exists()
        }
        #[cfg(not(windows))]
        {
            for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
                if let Ok(dir) = std::env::var(var) {
                    if std::path::Path::new(&dir).join("discord-ipc-0").exists() {
                        return true;
                    }
                }
            }
            std::path::Path::new("/tmp/discord-ipc-0").exists()
        }
    }

    pub fn set_enabled(&self, on: bool) {
        if let Ok(mut g) = self.enabled.lock() {
            *g = on;
        }
        if !on {
            if let Ok(mut c) = self.client.lock() {
                if let Some(mut ipc) = c.take() {
                    let _ = ipc.clear_activity();
                    let _ = ipc.close();
                }
            }
        }
    }

    pub fn update(&self, info: Option<PresenceInfo>) {
        let on = self.enabled.lock().map(|g| *g).unwrap_or(false);
        if !on {
            return;
        }
        let client_arc = Arc::clone(&self.client);
        std::thread::spawn(move || {
            let Ok(mut guard) = client_arc.lock() else {
                return;
            };
            let Some(info) = info else {
                if let Some(ref mut ipc) = *guard {
                    let _ = ipc.clear_activity();
                }
                return;
            };

            if guard.is_none() {
                if let Ok(mut ipc) = DiscordIpcClient::new(CLIENT_ID) {
                    if ipc.connect().is_ok() {
                        *guard = Some(ipc);
                    }
                }
            }

            if let Some(ref mut ipc) = *guard {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                let start = now - info.position_sec.round() as i64;
                let end = start + info.duration_sec.round() as i64;

                let mut act = activity::Activity::new()
                    .details(&info.title)
                    .state(&info.artist)
                    .activity_type(activity::ActivityType::Listening)
                    .timestamps(activity::Timestamps::new().start(start).end(end));

                if let Some(ref cover) = info.cover_url {
                    act = act.assets(activity::Assets::new().large_image(cover));
                }

                if ipc.set_activity(act).is_err() {
                    let _ = ipc.close();
                    *guard = None;
                }
            }
        });
    }
}
